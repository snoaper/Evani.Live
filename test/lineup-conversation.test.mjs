import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { buildSync } from 'esbuild'

// Use the real planner peer and transcript accumulator, with synthetic audio,
// local signalling and a controlled clock. No browser or platform connection.
const script = buildSync({
  entryPoints: ['src/shared/lineupConversation.ts'],
  platform: 'browser',
  format: 'cjs',
  bundle: true,
  write: false,
}).outputFiles[0].text
const audio = () =>
  Object.assign(new EventTarget(), {
    kind: 'audio',
    readyState: 'live',
    stop() {
      this.readyState = 'ended'
    },
  })
function fixture(t, options = {}) {
  t.mock.timers.enable({ apis: ['Date', 'setInterval', 'setTimeout'], now: 100_000 })
  const module = { exports: {} },
    page = new EventTarget()
  const mic = audio(),
    remote = audio(),
    sent = [],
    tracks = [],
    requests = [],
    events = []
  const channel = {
    readyState: 'open',
    send(raw) {
      sent.push(JSON.parse(raw))
    },
    close() {
      this.readyState = 'closed'
      this.onclose?.()
    },
  }
  const input = { getAudioTracks: () => [mic], getTracks: () => [mic] }
  const getUserMedia = t.mock.fn(async () => {
    await options.permission
    return input
  })
  const answer = t.mock.fn()
  class Peer {
    iceGatheringState = 'complete'
    addTrack(track) {
      tracks.push(track)
    }
    createDataChannel() {
      return channel
    }
    async createOffer() {
      return { sdp: 'offer' }
    }
    async setLocalDescription() {
      this.localDescription = { sdp: 'microphone offer' }
    }
    async setRemoteDescription(description) {
      answer(description)
      this.ontrack({ track: remote })
    }
    close() {
      this.closed = true
    }
  }
  class Speaker {
    async play() {}
    pause() {}
  }
  new Function('module', 'window', 'navigator', 'RTCPeerConnection', 'MediaStream', 'Audio', script)(
    module,
    page,
    { mediaDevices: { getUserMedia } },
    Peer,
    class {},
    Speaker,
  )
  const request = async (command) => {
    requests.push(command)
    events.push(['request', command.type])
    if (options[command.type]) return options[command.type](command)
    switch (command.type) {
      case 'begin':
        return { active: true }
      case 'offer':
        return { answer: 'answer' }
      case 'check':
        return { active: true, cost: 0.0125 }
      case 'stop':
        return { active: false }
      default:
        throw Error('Unexpected request')
    }
  }
  const callbacks = {
    status: (...args) => events.push(['status', ...args]),
    cost: (usd) => events.push(['cost', usd]),
    transcript: (...args) => events.push(['text', ...args]),
  }
  const handle = module.exports.startLineupConversation(request, callbacks, options.context)
  t.after(handle.stop)
  function message(type, fields = {}) {
    channel.onmessage({ data: JSON.stringify({ type, ...fields }) })
  }
  const delta = (input, text) =>
    message('session.' + (input ? 'input' : 'output') + '_transcript.delta', { delta: text, start_ms: 0, end_ms: 50 })
  async function connect() {
    await flush()
    message('session.started')
  }
  const tick = async (ms) => {
    t.mock.timers.tick(ms)
    await flush()
  }
  const types = () => requests.map((r) => r.type)
  const statuses = () => events.filter((e) => e[0] === 'status')
  return {
    handle,
    getUserMedia,
    page,
    mic,
    remote,
    tracks,
    sent,
    answer,
    requests,
    events,
    types,
    statuses,
    message,
    delta,
    connect,
    tick,
  }
}

test('begin returns an immediate stop handle, exchanges microphone audio only and selects the briefing prompt', async (t) => {
  const f = fixture(t)
  assert.equal(typeof f.handle.stop, 'function')
  assert.deepEqual(f.types(), ['begin'])
  assert.equal(f.getUserMedia.mock.callCount(), 0)
  await f.connect()
  assert.equal(f.getUserMedia.mock.calls[0].arguments[0].video, false)
  assert.deepEqual(f.tracks, [f.mic])
  assert.deepEqual(f.statuses(), [['status', 'connected']])
  const id = f.requests[0].id
  assert.deepEqual(f.requests, [
    { type: 'begin', id },
    { type: 'offer', id, sdp: 'microphone offer', lineup: true },
  ])
  f.delta(true, 'Make three thumbnails')
  await f.tick(2000)
  assert.deepEqual(f.sent, [])
  assert.deepEqual(f.types(), ['begin', 'offer', 'check'])
  assert.deepEqual(f.events.at(-1), ['cost', 0.0125])
  assert.ok(f.events.some((e) => e[0] === 'text' && e[1] === 'you' && e[2] === 'Make three thumbnails' && e[3]))
  assert.ok(f.requests.every((request) => request.id === id))
})

test('only the lineup offer receives the editor snapshot captured before microphone permission', async (t) => {
  const context = {
    title: 'Puzzle night',
    description: 'Live puzzle round.',
    notes: 'Keep it quick.',
    start: '2031-02-01T18:00',
    timezone: 'Europe/London',
    selected: 1,
    segments: [
      {
        topic: 'Round one',
        script: 'A private draft line.',
        shot: 'link',
        link: 'https://example.com/play',
        minutes: 20,
      },
    ],
  }
  const snapshot = structuredClone(context)
  const permission = Promise.withResolvers()
  const f = fixture(t, { context, permission: permission.promise })
  await flush()
  assert.deepEqual(f.types(), ['begin'])
  context.segments[0].script = 'A later edit'
  permission.resolve()
  await f.connect()
  await f.tick(2000)
  f.handle.stop()
  assert.deepEqual(f.types(), ['begin', 'offer', 'check', 'stop'])
  assert.deepEqual(f.requests[1].context, snapshot)
  assert.equal(f.requests[1].lineup, true)
  for (const command of f.requests.filter((r) => r.type !== 'offer')) assert.ok(!('context' in command))
  assert.deepEqual(f.sent, [{ type: 'session.close' }])
})

test('Build can synchronously read both partial lines as final before stop releases the host', async (t) => {
  const f = fixture(t)
  await f.connect()
  f.delta(true, 'Try a live demo')
  f.delta(false, 'Which one?')
  assert.deepEqual(f.events.slice(-2), [
    ['text', 'you', 'Try a live demo', false],
    ['text', 'producer', 'Which one?', false],
  ])
  f.handle.stop()
  assert.deepEqual(f.events.slice(-3), [
    ['text', 'you', 'Try a live demo', true],
    ['text', 'producer', 'Which one?', true],
    ['request', 'stop'],
  ])
  assert.equal(f.mic.readyState, 'ended')
  assert.equal(f.remote.readyState, 'ended')
  assert.deepEqual(f.sent, [{ type: 'session.close' }])
  const count = f.events.length
  f.handle.stop()
  f.delta(false, 'Late words')
  f.message('session.closed')
  await f.tick(30_000)
  assert.equal(f.events.length, count)
})

test('an accepted begin arriving after stop releases only its own ID and never opens a microphone', async (t) => {
  const pending = Promise.withResolvers()
  const f = fixture(t, { begin: () => pending.promise })
  f.handle.stop()
  assert.deepEqual(f.types(), ['begin', 'stop'])
  pending.resolve({ active: true })
  await flush()
  assert.deepEqual(f.types(), ['begin', 'stop', 'stop'])
  assert.ok(f.requests.every((r) => r.id === f.requests[0].id))
  assert.equal(f.getUserMedia.mock.callCount(), 0)
  assert.deepEqual(f.statuses(), [])
})

test('a late microphone grant after cancellation closes the track without an offer', async (t) => {
  const pending = Promise.withResolvers()
  const f = fixture(t, { permission: pending.promise })
  await flush()
  assert.equal(f.getUserMedia.mock.callCount(), 1)
  f.handle.stop()
  pending.resolve()
  await flush()
  assert.equal(f.mic.readyState, 'ended')
  assert.deepEqual(f.types(), ['begin', 'stop'])
  assert.deepEqual(f.statuses(), [])
})

test('a microphone permission response after sleep cannot start a billable offer on an expired lease', async (t) => {
  const pending = Promise.withResolvers()
  const f = fixture(t, { permission: pending.promise })
  await flush()
  t.mock.timers.setTime(Date.now() + 10_000)
  pending.resolve()
  await flush()
  assert.deepEqual(f.types(), ['begin', 'stop'])
  assert.equal(f.mic.readyState, 'ended')
  assert.match(f.statuses()[0][2], /connection/i)
})

test('late negotiation and heartbeat results cannot reopen the peer or rewrite cost after stop', async (t) => {
  const exchange = Promise.withResolvers(),
    check = Promise.withResolvers()
  const f = fixture(t, { offer: () => exchange.promise, check: () => check.promise })
  await flush()
  await f.tick(2000)
  f.handle.stop()
  const count = f.events.length
  exchange.resolve({ answer: 'late' })
  check.resolve({ active: true, cost: 0.9 })
  await flush()
  assert.equal(f.answer.mock.callCount(), 0)
  assert.equal(f.events.length, count)
  assert.equal(f.mic.readyState, 'ended')
  assert.deepEqual(f.types(), ['begin', 'offer', 'check', 'stop'])
})

test('a stalled lease check is never duplicated, and the peer closes before the host lease expires', async (t) => {
  const pending = Promise.withResolvers()
  const f = fixture(t, { check: () => pending.promise })
  await f.connect()
  await f.tick(8499)
  assert.deepEqual(f.types(), ['begin', 'offer', 'check'])
  f.delta(true, 'Keep this')
  await f.tick(1)
  assert.deepEqual(f.events.slice(-3, -1), [
    ['text', 'you', 'Keep this', true],
    ['request', 'stop'],
  ])
  assert.match(f.statuses()[1][2], /connection/i)
  assert.equal(f.mic.readyState, 'ended')
  pending.resolve({ active: true, cost: 0.1 })
  await f.tick(12000)
  assert.equal(f.statuses().length, 2)
  assert.ok(!f.events.some((e) => e[0] === 'cost'))
})

test('host rejection and session loss end the call once with a readable message', async (t) => {
  const f = fixture(t, { offer: () => ({ error: 'Check model access.' }) })
  await flush()
  assert.deepEqual(f.statuses(), [['status', 'closed', 'Check model access.']])
  assert.deepEqual(f.types(), ['begin', 'offer', 'stop'])
  assert.equal(f.mic.readyState, 'ended')
  assert.equal(f.answer.mock.callCount(), 0)
})

test('the studio going busy closes voice while preserving the conversation', async (t) => {
  const f = fixture(t, { check: () => ({ active: false }) })
  await f.connect()
  await f.tick(1800)
  f.delta(false, 'One last thought')
  await f.tick(200)
  assert.deepEqual(f.events.slice(-3), [
    ['text', 'producer', 'One last thought', true],
    ['request', 'stop'],
    ['status', 'closed', 'Voice planning ended.'],
  ])
  assert.equal(f.mic.readyState, 'ended')
  assert.equal(f.remote.readyState, 'ended')
})

test('pagehide also cancels a pending begin and ignores any later error', async (t) => {
  const pending = Promise.withResolvers()
  const f = fixture(t, { begin: () => pending.promise })
  f.page.dispatchEvent(new Event('pagehide'))
  pending.reject(Error('private transport error'))
  await flush()
  assert.deepEqual(f.statuses(), [['status', 'closed', 'Voice planning ended.']])
  assert.deepEqual(f.types(), ['begin', 'stop'])
  assert.equal(f.getUserMedia.mock.callCount(), 0)
})
