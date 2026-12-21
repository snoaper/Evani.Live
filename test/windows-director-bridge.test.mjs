import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Exercise both halves of IPC with simulated media and a stub SDP exchange.
// This test never loads Electron, connects to a service, or opens a device.
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    export { WindowsProducer } from './src/main/windowsProducer'
    export { attachWindowsProducer } from './src/renderer/src/windowsProducerBridge'
  `,
  },
  platform: 'node',
  format: 'cjs',
  write: false,
  bundle: true,
  external: ['./windowsProducerMedia', './windowsAgenda', './windowsPeer', './producerModel'],
  define: { 'process.env.EVANI_OPENAI_API_KEY': JSON.stringify('test-only') },
})
const load = new Function('module', 'require', outputFiles[0].text)
const require = createRequire(import.meta.url)
const jpeg = 'data:image/jpeg;base64,/9j/AAAA'
const turn = () => new Promise((resolve) => setImmediate(resolve))

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'evani-windows-director-'))
  const sent = [],
    replies = [],
    peers = [],
    channels = [],
    reasons = [],
    commands = [],
    requested = [],
    pages = []
  const mocks = {
    './producerModel': { exchangeProducer: async () => 'answer', ProducerModelError: Error },
    './windowsProducerMedia': {
      producerFrame: async () => jpeg,
      startProducerMedia(options) {
        const channel = { ...options, stop: t.mock.fn() }
        channels.push(channel)
        return channel
      },
    },
    './windowsAgenda': {
      WindowsAgenda: class {
        sync(state, agenda, action) {
          if (action?.type === 'agendaPage') this.visible = action.visible
          if (!state.safe) this.visible = false
          pages.push(!!this.visible)
          return { visible: !!this.visible }
        }
        dispose() {}
      },
    },
    './windowsPeer': {
      startWindowsPeer(callbacks, screen, director) {
        const peer = {
          callbacks,
          screen,
          director,
          board: t.mock.fn(),
          context: t.mock.fn(),
          audio: t.mock.fn(),
          frame: t.mock.fn(),
          close: t.mock.fn(),
        }
        peers.push(peer)
        return peer
      },
    },
  }
  const module = {}
  load(module, (id) => mocks[id] ?? require(id))
  const { WindowsProducer, attachWindowsProducer } = module.exports
  let engine, listen
  const detach = attachWindowsProducer({
    onProducerCommand(fn) {
      listen = fn
      return () => {
        listen = undefined
      }
    },
    producerReply(reply) {
      replies.push(reply)
      return engine.reply(reply)
    },
  })
  const director = {
    id: 'private-revision',
    mode: 'off',
    status: 'Idle',
    sources: [
      { kind: 'camera', id: 'private-camera', title: 'Private Device', slot: 1, ready: true },
      { kind: 'screen', id: 'private-screen', title: 'Private Title', slot: 2, ready: true },
      { kind: 'camera', id: 'unapproved', title: 'Excluded Camera' },
    ],
  }
  const state = {
    safe: true,
    live: true,
    title: 'Show',
    chat: [],
    rpc: {},
    micPipe: 'chosen',
    picture: null,
    director,
    feeds: {
      async sample(ids) {
        requested.push(ids)
        return [
          { kind: 'camera', slot: 1, data: jpeg },
          { kind: 'screen', slot: 4, data: jpeg + 'UNAPPROVED' },
        ]
      },
      stop: t.mock.fn(),
    },
    command: (cmd) => commands.push(cmd),
    disarm: (reason) => {
      director.mode = 'off'
      director.id += '-off'
      reasons.push(reason)
    },
  }
  const make = () =>
    new WindowsProducer(
      dir,
      'project',
      undefined,
      () => ({ ...state }),
      () => {},
      (cmd) => {
        sent.push(cmd)
        listen(cmd)
        return true
      },
    )
  engine = make()
  async function connect() {
    const p = peers.at(-1)
    assert.equal(
      await p.callbacks.exchange(
        'v=0\r\nm=audio 9 RTP\r\nm=application 9 SCTP\r\n' + (p.screen ? 'm=video 9 RTP\r\n' : ''),
      ),
      'answer',
    )
    p.callbacks.status('connected')
    await turn()
    return p
  }
  const start = async (mode, screen = false) => {
    if (screen) engine.sync({ type: 'screen', on: true })
    engine.sync({ type: 'enable', on: true })
    await connect()
    assert.ok(engine.readyToDirect(mode))
    director.mode = mode
    engine.sync()
    return connect()
  }
  t.after(() => {
    engine.dispose()
    detach()
    rmSync(dir, { recursive: true, force: true })
  })
  return { engine, state, connect, start, make, requested, sent, replies, peers, pages, channels, reasons, commands }
}

test('only an active private reader receives fresh ordered host fragments over an existing connection', async (t) => {
  const { engine, state, connect, peers, sent, replies, commands } = fixture(t)
  const speech = []
  const receive = (text, boundary) => speech.push([text, boundary])
  engine.sync({ type: 'enable', on: true })
  const p = await connect()
  p.callbacks.hostSpeech('No subscription', false)
  assert.ok(!replies.some((m) => m.type === 'hostSpeech'))
  state.hostSpeech = receive
  engine.sync()
  assert.equal(peers.length, 1)
  p.callbacks.hostSpeech('Spoken', false)
  p.callbacks.hostSpeech(' text', false)
  p.callbacks.hostSpeech(' next', true)
  assert.deepEqual(speech, [
    ['Spoken', true],
    [' text', false],
    [' next', true],
  ])
  const previous = replies.at(-1)
  const next = { ...previous, seq: 4, boundary: false, text: 'after' }
  for (const bad of [
    { seq: 3 },
    { seq: 4.1 },
    { seq: NaN },
    { run: 'other' },
    { id: 'previous' },
    { text: '' },
    { text: 10 },
    { text: 'x'.repeat(4097) },
    { boundary: 'false' },
    { at: NaN },
    { at: Date.now() - 3000 },
    { at: Date.now() + 3000 },
  ])
    await engine.reply({ ...next, ...bad })
  assert.equal(speech.length, 3)
  await engine.reply({ ...next, seq: 5 })
  assert.deepEqual(speech.at(-1), ['after', true])
  assert.doesNotMatch(JSON.stringify({ sent, view: engine.sync() }), /Spoken/)
  state.hostSpeech = undefined
  engine.sync()
  p.callbacks.hostSpeech('Paused', true)
  assert.equal(replies.at(-1), previous)
  state.hostSpeech = receive
  engine.sync()
  await engine.reply({ ...next, seq: 6 })
  assert.equal(speech.length, 4)
  p.callbacks.hostSpeech('Resume', false)
  assert.deepEqual(speech.at(-1), ['Resume', true])
  assert.equal(peers.length, 1)
  state.safe = false
  p.callbacks.hostSpeech('No privacy', true)
  state.safe = true
  state.hold = 'On break'
  p.callbacks.hostSpeech('On break', true)
  state.hold = undefined
  state.micPipe = null
  p.callbacks.hostSpeech('Muted', true)
  engine.sync()
  state.micPipe = 'chosen'
  engine.sync()
  p.callbacks.hostSpeech('Replaced', true)
  const replacement = await connect()
  replacement.callbacks.hostSpeech('First', false)
  assert.deepEqual(speech.slice(5), [['First', true]])
  assert.deepEqual(commands, [])
})

test('voice mode needs no camera access and ignores stale, unapproved and automatic cuts', async (t) => {
  const { engine, state, start, requested, peers, channels, commands, sent, reasons } = fixture(t)
  const p = await start('voice')
  assert.equal(p.director, true)
  assert.equal(p.screen, false)
  assert.equal(engine.readyToDirect('auto'), false)
  assert.deepEqual(requested, [])
  const command = { origin: 'voice', shot: 'camera' }
  p.callbacks.direct(command)
  p.callbacks.direct({ origin: 'voice', shot: 'camera', slot: 2 })
  p.callbacks.direct({ origin: 'auto', shot: 'camera', slot: 1 })
  const id = sent.filter((m) => m.type === 'start').at(-1).id
  for (const at of [Date.now() - 4000, Date.now() + 4000, NaN]) await engine.reply({ id, type: 'direct', command, at })
  peers[0].callbacks.direct(command)
  state.micPipe = null
  engine.sync()
  p.callbacks.direct(command)
  assert.deepEqual(commands, [command])
  assert.equal(channels.at(-1).stop.mock.callCount(), 1)
  assert.equal(p.close.mock.callCount(), 1)
  assert.equal(state.director.mode, 'off')
  assert.equal(reasons.length, 1)
})

test('Auto sees the masked program and approved tiles only, and cuts to fresh slots only', async (t) => {
  const { engine, state, start, requested, commands, sent, replies } = fixture(t)
  state.picture = { source: 'private-relay', pout: 'private-pipe', masks: [] }
  const p = await start('auto', true)
  assert.equal(p.screen, true)
  assert.deepEqual(requested, [['private-camera', 'private-screen']])
  assert.deepEqual(p.board.mock.calls[0].arguments[0], {
    program: jpeg,
    sources: [{ kind: 'camera', slot: 1, data: jpeg }],
  })
  const cmd = { origin: 'auto', shot: 'camera', slot: 1 }
  p.callbacks.direct(cmd)
  p.callbacks.direct({ ...cmd, shot: 'screen', slot: 2 })
  p.callbacks.direct({ ...cmd, shot: 'screen', slot: 4 })
  p.callbacks.direct({ ...cmd, slot: 0 })
  const future = Date.now() + 3000
  const clock = t.mock.method(Date, 'now', () => future)
  p.callbacks.direct(cmd)
  clock.mock.restore()
  assert.deepEqual(commands, [cmd])
  assert.doesNotMatch(JSON.stringify({ sent, replies }), /private|unapproved|excluded/i)
  assert.equal(engine.sync().director.id, undefined)
  engine.sync({ type: 'screen', on: false })
  assert.equal(state.director.mode, 'off')
  assert.equal(state.feeds.stop.mock.callCount(), 1)
  assert.equal(p.close.mock.callCount(), 1)
})

test('switches clear the private board without disarming Auto, but four missing frames disarm', async (t) => {
  const { engine, state, start, commands, reasons } = fixture(t)
  const p = await start('auto', true)
  const blank = { program: null, sources: [] }
  state.switching = true
  for (let i = 0; i < 5; i++) await engine.sample(engine.peer)
  assert.equal(state.director.mode, 'auto')
  assert.deepEqual(p.board.mock.calls.at(-1).arguments[0], blank)
  p.callbacks.direct({ origin: 'auto', shot: 'camera', slot: 1 })
  assert.deepEqual(commands, [])
  state.switching = false
  const now = Date.now()
  const clock = t.mock.method(Date, 'now', () => now)
  state.feeds.sample = async () => {
    clock.mock.mockImplementation(() => now + 1500)
    return [{ kind: 'camera', slot: 1, data: jpeg }]
  }
  await engine.sample(engine.peer)
  clock.mock.restore()
  assert.deepEqual(p.board.mock.calls.at(-1).arguments[0], blank)
  state.feeds.sample = async () => []
  for (let i = 0; i < 3; i++) await engine.sample(engine.peer)
  assert.equal(state.director.mode, 'off')
  assert.equal(reasons.length, 1)
  assert.equal(p.close.mock.callCount(), 1)
})

test('loss of display privacy revokes the peer and discards a pending board', async (t) => {
  const { start, state, engine, commands } = fixture(t)
  let release
  state.feeds.sample = () =>
    new Promise((resolve) => {
      release = resolve
    })
  const p = await start('auto', true)
  state.safe = false
  p.callbacks.direct({ origin: 'voice', shot: 'back' })
  assert.equal(engine.sync(), undefined)
  release([{ kind: 'camera', slot: 1, data: jpeg }])
  await turn()
  assert.deepEqual(commands, [])
  assert.equal(p.board.mock.callCount(), 0)
  assert.equal(state.feeds.stop.mock.callCount(), 1)
  assert.equal(state.director.mode, 'off')
  assert.equal(p.close.mock.callCount(), 1)
})

test('only a confirmed full-camera cut reuses its approved fresh tile as PROGRAM', async (t) => {
  const { engine, state, start } = fixture(t)
  const p = await start('auto', true)
  const board = () => p.board.mock.calls.at(-1).arguments[0]
  assert.equal(board().program, null)
  state.programCamera = 1
  await engine.sample(engine.peer)
  assert.equal(board().program, jpeg)
  assert.equal(board().program, board().sources[0].data)
  state.programCamera = 4
  state.feeds.sample = async () => [{ kind: 'camera', slot: 4, data: jpeg }]
  await engine.sample(engine.peer)
  assert.deepEqual(board(), { program: null, sources: [] })
  state.programCamera = 1
  state.feeds.sample = async () => {
    state.programCamera = undefined
    return [{ kind: 'camera', slot: 1, data: jpeg }]
  }
  await engine.sample(engine.peer)
  assert.equal(board().program, null)
})

test('a replaced source with the same slot invalidates pending captures and proposals', async (t) => {
  const { engine, state, start, commands, connect } = fixture(t)
  let release
  state.feeds.sample = () =>
    new Promise((resolve) => {
      release = resolve
    })
  const p = await start('voice', true)
  const cmd = { origin: 'voice', shot: 'host' }
  state.director.sources[0].id = 'replacement'
  p.callbacks.direct(cmd)
  engine.sync()
  release([{ kind: 'camera', slot: 1, data: jpeg }])
  await turn()
  assert.equal(p.board.mock.callCount(), 0)
  assert.equal(p.close.mock.callCount(), 1)
  assert.equal(state.feeds.stop.mock.callCount(), 1)
  const next = await connect()
  p.callbacks.direct(cmd)
  next.callbacks.status('closed')
  assert.equal(state.director.mode, 'off')
  assert.deepEqual(commands, [])
})

test('only live connected peers can show a private agenda, and links stay local', async (t) => {
  const { engine, state, connect, make, sent, pages } = fixture(t)
  const agenda = { topics: ['Intro'], current: 0, done: [false], links: ['https://example.com/private'] }
  engine.sync({ type: 'agenda', agenda })
  engine.sync({ type: 'enable', on: true })
  const p = await connect()
  p.callbacks.agenda(true)
  assert.equal(pages.at(-1), true)
  const id = sent.find((m) => m.type === 'start').id
  await engine.reply({ type: 'agenda', id, visible: false, at: Date.now() - 6000 })
  assert.equal(pages.at(-1), true)
  agenda.links = ['https://example.com/private2']
  engine.sync({ type: 'agenda', agenda })
  assert.doesNotMatch(JSON.stringify(sent), /private|example\.com/)
  state.safe = false
  assert.equal(engine.sync(), undefined)
  p.callbacks.agenda(true)
  assert.equal(pages.at(-1), false)
  state.safe = true
  const fresh = make()
  assert.deepEqual(fresh.sync().agenda, agenda)
  fresh.dispose()
})

test('a guided screen transition suppresses temporary frames without a second paid peer', async (t) => {
  const { engine, state, connect, peers } = fixture(t)
  const screen = { source: 'game', pout: 'cropped', masks: [] }
  state.picture = screen
  engine.sync({ type: 'screen', on: true })
  engine.sync({ type: 'enable', on: true })
  const p = await connect()
  assert.ok(p.screen)
  p.frame.mock.resetCalls()
  state.switching = true
  state.picture = null
  assert.ok(engine.sync().listening)
  await engine.sample(engine.peer)
  assert.equal(p.frame.mock.callCount(), 0)
  assert.equal(p.close.mock.callCount(), 0)
  state.switching = false
  state.picture = { ...screen, source: 'camera window' }
  engine.sync()
  await engine.sample(engine.peer)
  assert.equal(p.frame.mock.callCount(), 1)
  assert.equal(peers.length, 1)
  state.switching = true
  state.picture = null
  engine.sync({ type: 'screen', on: false })
  assert.equal(p.close.mock.callCount(), 1)
  assert.equal(peers[1].screen, false)
})
