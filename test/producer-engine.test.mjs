import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export * from './src/shared/liveProducer'
      export { LiveProducer } from './src/main/liveProducer'
      export { ProducerModelError } from './src/main/producerModel'
    `,
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  write: false,
})
const { LiveProducer, ProducerModelError, PRODUCER_LIMIT, cleanAgenda, agendaFromText, producerActionOf } =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))

const enable = { type: 'enable', on: true }
const screen = { type: 'screen', on: true }
const audio = 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n'
const video = audio + 'm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'
const hint = { kind: 'try', text: 'Hide the playhead.' }
const silence = { title: '', topic: '', next: '', chat: [] }

// Exercise the real session timer and cost accounting without opening
// devices, making a network request or waiting through a full show.
function fixture(t, exchange = async () => 'answer', key = 'fixture-secret') {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1_000_000 })
  const calls = []
  const producer = new LiveProducer(agendaFromText('Music\nBridge\nQuestions'), () => {}, {
    key,
    now: () => Date.now(),
    exchange(_, sdp, context, signal) {
      calls.push({ sdp, context, signal })
      return exchange()
    },
  })
  t.after(() => producer.dispose())
  const context = (overrides = {}) =>
    producer.context({
      title: 'The show',
      chat: [],
      live: true,
      mic: true,
      safe: true,
      screenAvailable: true,
      ...overrides,
    })
  context()
  async function connect(sdp = audio) {
    assert.equal(await producer.exchange(sdp), 'answer')
    producer.status('connected')
  }
  return { producer, context, calls, connect, tick: (ms) => t.mock.timers.tick(ms), view: () => producer.view() }
}

test('agenda edits retain duplicate topics and progress, invalid control messages are rejected', () => {
  const before = cleanAgenda({ topics: ['  Intro  ', 'Game', 'Game'], done: [true, true, false], current: 0 })
  assert.equal(before.current, 2)
  assert.deepEqual(agendaFromText('Game\r\n\nGame\nNew', before), {
    topics: ['Game', 'Game', 'New'],
    done: [true, false, false],
    current: 1,
  })
  assert.equal(cleanAgenda({ topics: ['One'], done: [true] }).current, 1)
  assert.deepEqual(producerActionOf({ ...enable, apiKey: 'ignored' }), enable)
  for (const raw of [null, { type: 'enable', on: 'true' }, { type: 'screen', on: 1 }, { type: 'send' }])
    assert.equal(producerActionOf(raw), null)
  for (const topics of [[42], [' '], ['x'.repeat(161)], Array(31).fill('X')])
    assert.equal(producerActionOf({ type: 'agenda', agenda: { topics } }), null)
})

test('no key prevents any connection while agenda edits remain available', async (t) => {
  const { producer, calls, view } = fixture(t, assert.fail, '')
  producer.act(enable)
  producer.act({ type: 'agenda', agenda: agendaFromText('New') })
  await assert.rejects(producer.exchange(audio))
  assert.equal(view().ready, false)
  assert.equal(view().active, false)
  assert.deepEqual(view().agenda.topics, ['New'])
  assert.equal(calls.length, 0)
})

test('video requires both opt-in and an available source, mode changes close the prior connection', async (t) => {
  const { producer, context, calls, connect, view, tick } = fixture(t)
  await assert.rejects(producer.exchange(audio))
  producer.act(enable)
  await assert.rejects(producer.exchange(video))
  await connect()
  await assert.rejects(producer.exchange(audio))
  tick(60_000)
  assert.equal(view().cost, 0.05)
  producer.act(screen)
  assert.ok(calls[0].signal.aborted)
  await assert.rejects(producer.exchange(audio))
  await connect(video)
  tick(60_000)
  assert.ok(Math.abs(view().cost - 0.12) < 1e-8)
  context({ screenAvailable: false })
  assert.ok(calls[1].signal.aborted)
  await assert.rejects(producer.exchange(video))
  await connect()
  assert.deepEqual(
    calls.map((c) => c.sdp),
    [audio, video, audio],
  )
  producer.act({ ...enable, on: false })
  assert.ok(calls[2].signal.aborted)
  assert.equal(view().active, false)
  assert.ok(Math.abs(view().cost - 0.1325) < 1e-8)
})

test('fresh viewer chat accompanies the current and next uncompleted topics without author details', async (t) => {
  const { producer, context, connect, calls, view, tick } = fixture(t)
  const chat = ['old', 'mine', 'future', '@channel which loop?'].map((text, i) => ({
    id: String(i),
    author: 'private-name',
    text,
    at: Date.now() + [-1, 0, 9000, 0][i],
    mine: i === 1,
  }))
  context({ chat })
  assert.deepEqual(producer.peerContext(), silence)
  producer.act(enable)
  await connect()
  assert.deepEqual(calls[0].context, {
    title: 'The show',
    topic: 'Music',
    next: 'Bridge',
    chat: [{ id: '3', text: '@viewer which loop?' }],
  })
  assert.doesNotMatch(JSON.stringify(view()), /fixture-secret|which loop|private-name|webrtc-datachannel/)
  producer.cue(hint)
  tick(1_000)
  producer.act({ type: 'agenda', agenda: { ...view().agenda, done: [true, false, true], current: 1 } })
  assert.deepEqual(producer.peerContext(), { title: 'The show', topic: 'Bridge', next: '', chat: [] })
  assert.deepEqual(view().cues, [])
  assert.equal(calls.length, 1)
  assert.equal(calls[0].signal.aborted, false)
})

test('mute, break, offline and unprotected display hide cues and require a fresh connection', async (t) => {
  const { producer, context, calls, connect, view } = fixture(t)
  producer.act(enable)
  for (const reason of [{ mic: false }, { hold: 'Intro' }, { safe: false }, { live: false }]) {
    await connect()
    context(reason)
    assert.ok(calls.at(-1).signal.aborted)
    assert.deepEqual(producer.peerContext(), silence)
    assert.equal(view().active, false)
    await assert.rejects(producer.exchange(audio))
    context()
    producer.cue(hint)
    assert.deepEqual(view().cues, [])
  }
  assert.equal(calls.length, 4)
})

test('only three ordered, fresh and distinct cues can appear, chat cues require actual chat', async (t) => {
  const { producer, context, connect, view, tick } = fixture(t)
  producer.act(enable)
  await connect()
  const chat = { kind: 'chat', text: 'Replay that one?' }
  const check = { kind: 'check', text: 'Check the units.' }
  for (const invalid of [
    null,
    chat,
    { kind: 'other', text: 'No' },
    { ...hint, text: ' '.repeat(5) },
    { ...hint, text: 'x'.repeat(181) },
  ])
    producer.cue(invalid)
  assert.deepEqual(view().cues, [])
  context({ chat: [{ id: '1', author: 'Alex', text: 'Again?', at: Date.now() }] })
  for (const cue of [hint, chat, check]) producer.cue(cue)
  assert.deepEqual(view().cues, [check, chat, hint])
  tick(15000)
  producer.cue({ ...hint, text: 'HIDE the playhead!' })
  assert.deepEqual(view().cues, [])
})

test('three hours of video and a resumed connection share the same $20 stream budget', async (t) => {
  const { producer, calls, connect, tick, view } = fixture(t)
  assert.equal(PRODUCER_LIMIT, 20)
  producer.act(enable)
  producer.act(screen)
  await connect(video)
  tick(180 * 60_000)
  assert.ok(Math.abs(view().cost - 12.6) < 1e-8)
  producer.status('closed')
  const paused = view().cost
  tick(15_000)
  assert.equal(view().cost, paused)
  await connect(video)
  tick(105 * 60_000)
  assert.equal(view().active, true)
  for (let i = 0; i < 60 && view().active; i++) tick(1000)
  assert.ok(calls[1].signal.aborted)
  assert.ok(view().cost > 19.95 && view().cost <= PRODUCER_LIMIT)
  assert.match(view().status, /\$20/)
  producer.act(enable)
  await assert.rejects(producer.exchange(video))
  assert.equal(calls.length, 2)
})

test('a late SDP answer cannot replace a new session and disposal permanently closes the peer', async (t) => {
  const pending = []
  const { producer, context, calls, view } = fixture(t, () => new Promise((resolve) => pending.push(resolve)))
  producer.act(enable)
  const first = producer.exchange(audio)
  context({ mic: false })
  context()
  const second = producer.exchange(audio)
  pending[0]('stale')
  await assert.rejects(first)
  assert.ok(calls[0].signal.aborted)
  assert.equal(calls[1].signal.aborted, false)
  pending[1]('current')
  assert.equal(await second, 'current')
  producer.status('connected')
  producer.dispose()
  assert.ok(calls[1].signal.aborted)
  producer.act(enable)
  await assert.rejects(producer.exchange(audio))
  assert.equal(view().active, false)
})

test('connection timeout and frequent restarts are bounded', async (t) => {
  const { producer, tick, calls, view } = fixture(t)
  producer.act(enable)
  await producer.exchange(audio)
  tick(21_000)
  assert.equal(view().active, false)
  assert.ok(calls[0].signal.aborted)
  producer.act(enable)
  for (let i = 0; i < 4; i++) {
    await producer.exchange(audio)
    producer.status('closed')
  }
  await assert.rejects(producer.exchange(audio))
  assert.match(view().status, /limit/i)
  assert.equal(calls.length, 5)
  tick(60_000)
  producer.act(enable)
  await producer.exchange(audio)
  assert.equal(calls.length, 6)
})

test('rejected offers return safe error messages without charging an active session', async (t) => {
  let code
  const { producer, view } = fixture(t, async () => {
    throw new ProducerModelError(code)
  })
  for (const [status, reason] of [
    [401, /key/i],
    [403, /access/i],
    [429, /credits/i],
    [502, /connect/i],
  ]) {
    code = status
    producer.act(enable)
    await assert.rejects(producer.exchange(audio), /connection failed/i)
    assert.match(view().status, reason)
    assert.doesNotMatch(JSON.stringify(view()), /fixture-secret/)
    assert.equal(view().enabled, false)
    if (status < 500) assert.equal(view().cost, 0)
    else assert.ok(view().cost > 0)
  }
})
