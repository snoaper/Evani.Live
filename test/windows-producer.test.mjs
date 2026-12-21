import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { build } from 'esbuild'

// Exercise the real Windows strip wiring and producer engine without Electron,
// microphone access, an encoder, credentials or requests to OpenAI/YouTube.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evani-win-producer-'))
const outfile = path.join(dir, 'producer.cjs')
process.env.VIBEDECK_HEADLESS = '1'
process.env.EVANI_LIVE_TEST_DIR = dir
process.env.EVANI_OPENAI_API_KEY = 'test-only'
test.after(() => fs.rmSync(dir, { force: true, recursive: true }))
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { fixture } from './src/main/liveStream'
      export { selectProject } from './src/main/store'
      export { inputs } from './src/main/producerModel'
      export { channels, frames } from './src/main/windowsProducerMedia'
      export { attachWindowsProducer } from './src/renderer/src/windowsProducerBridge'
      export { peers } from './src/renderer/src/windowsPeer'
    `,
  },
  outfile,
  platform: 'node',
  format: 'cjs',
  bundle: true,
  plugins: [
    {
      name: 'producer-bridge-fixture',
      setup(b) {
        b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'stub' }))
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
          contents:
            "module.exports={app:{getPath:()=>process.env.EVANI_LIVE_TEST_DIR,getVersion:()=>'test',getAppPath:()=>process.env.EVANI_LIVE_TEST_DIR}}",
        }))
        b.onResolve({ filter: /\?raw$/ }, (a) => ({
          path: path.resolve(a.resolveDir, a.path.slice(0, -4)),
          namespace: 'raw',
        }))
        b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path), loader: 'text' }))
        b.onLoad({ filter: /windowsProducerMedia\.ts$/ }, () => ({
          contents: `
        export const channels = [], frames = []
        export function startProducerMedia(o) {
          const c = { ...o, stopped: false, stop() { c.stopped = true } }
          channels.push(c)
          return c
        }
        export function producerFrame(rpc, pout, masks) {
          return new Promise(resolve => frames.push({ pout, masks, resolve }))
        }
        export const directorCameraFrame = producerFrame
      `,
        }))
        b.onLoad({ filter: /producerModel\.ts$/ }, () => ({
          contents: `
        export const inputs = []
        export class ProducerModelError extends Error {}
        export async function exchangeProducer(key,sdp,context,signal) {
          inputs.push({ sdp, context, signal })
          return 'answer'
        }
      `,
        }))
        b.onLoad({ filter: /windowsPeer\.ts$/ }, () => ({
          contents: `
        export const peers = []
        export function startWindowsPeer(callbacks, screen) {
          const p = {
            callbacks, screen, contexts: [], pcm: [], frames: [], closed: false,
            context(x) { p.contexts.push(x) }, audio(x) { p.pcm.push(x) },
            frame(x) { p.frames.push(x) }, close() { p.closed = true }
          }
          peers.push(p)
          return p
        }
      `,
        }))
        b.onLoad({ filter: /[\\/]main[\\/]liveStream\.ts$/ }, (a) => ({
          loader: 'ts',
          contents:
            fs.readFileSync(a.path, 'utf8').replace('win.webContents.send(LIVE_UPDATE, liveView(id))', 'void id') +
            `
          export const fixture = {
            set(session, strip, send) {
              live = session
              stripRun = strip
              stripSent = ''
              win = send ? { isDestroyed: () => false, webContents: {
                isCrashed: () => false, isDestroyed: () => false, mainFrame: { send }, send: () => {}
              }} : null
            },
            sample() { return live.producer.sample(live.producer.peer) },
            studioLineup, showOf, shows, showFile, loadPlan, planYtBusy,
            breaks, studioOf, stripEvent, pushStrip, producerState, producerDisconnected, addChat
          }
        `,
        }))
      },
    },
  ],
})

const {
  fixture: f,
  selectProject,
  channels,
  frames,
  inputs,
  peers,
  attachWindowsProducer,
} = createRequire(import.meta.url)(outfile)
const { id: projectId } = selectProject(dir)

test('only the private panel can turn coaching on, and safe state follows the host’s live inputs', async (t) => {
  const settings = f.studioOf(projectId).saved.settings
  settings.mic = true
  settings.showTagline = false
  const child = { exitCode: null, signalCode: null }
  const session = {
    projectId,
    phase: 'starting',
    sourceId: 'screen:123',
    stats: {},
    listing: { title: 'Three models' },
    chat: [],
    stripWant: true,
    strip: { handle: '123', monitor: { x: 0, width: 3440, height: 1440 }, strip: { x: 2560 } },
    cropRight: 880,
    producerPlan: { id: 'monday', playlist: 'First prompt\nSecond prompt', notes: 'Private draft' },
    micHeardAt: Date.now(),
    mixerHas: { mic: true },
    helper: { rpc: {} },
    sound: { micPipe: 'chosen', plan: { mic: { kind: 'pc', on: true } } },
    stream: child,
    capture: child,
    video: { out: 'base', width: 1280, height: 720 },
    layer: { stacked: true },
    screen: { on: true, relay: { out: 'cropped', width: 1280, height: 720 } },
    pip: { on: true, rect: { x: 900, y: 440, w: 380, h: 280 } },
  }
  let excluded = false
  let feed
  const privateMessages = []
  const strip = {
    barUp: () => true,
    panelsUp: () => true,
    panelsExcluded: () => excluded,
    send: (msg) => privateMessages.push(msg),
    post: (value) => {
      feed = value
    },
  }
  const commands = []
  let listen
  const detach = attachWindowsProducer({
    onProducerCommand(fn) {
      listen = fn
      return () => {
        listen = undefined
      }
    },
    producerReply(reply) {
      return session.producer.reply(reply)
    },
  })
  const deliver = (channel, command) => {
    assert.equal(channel, 'live:producerCommand')
    commands.push(command)
    listen(command)
  }
  f.set(session, strip, deliver)
  t.after(() => {
    session.producer?.dispose()
    detach()
    f.set(null, null)
  })
  const sdp = (p) => 'v=0\r\nm=audio 9 RTP\r\nm=application 9 SCTP\r\n' + (p.screen ? 'm=video 9 RTP\r\n' : '')
  const connect = async (p) => {
    assert.equal(await p.callbacks.exchange(sdp(p)), 'answer')
    p.callbacks.status('connected')
    f.pushStrip()
  }
  const send = (action, from = 'panels') => f.stripEvent({ event: 'page', data: { type: 'producer', action } }, from)
  const start = { type: 'enable', on: true }
  f.pushStrip()
  assert.equal(feed.producer, undefined)
  excluded = true
  f.pushStrip()
  assert.deepEqual(feed.producer.agenda.topics, ['First prompt', 'Second prompt'])
  send(start)
  assert.equal(feed.producer.enabled, false)
  const agenda = { topics: ['Test speed', 'Try memory'], current: 1, done: [true, false] }
  send({ type: 'agenda', agenda })
  assert.deepEqual(feed.producer.agenda, agenda)
  session.phase = 'live'
  const camera = { kind: 'camera', id: 'webcam:63616d', slot: 2, ready: true }
  const shot = {
    ...session,
    sourceId: camera.id,
    directorShot: 'camera',
    directorHostReady: false,
    director: { active: true, moving: false, view: () => ({ sources: [camera] }) },
  }
  f.set(shot, strip)
  assert.equal(f.producerState(shot).programCamera, undefined)
  shot.directorHostReady = true
  assert.equal(f.producerState(shot).programCamera, 2)
  camera.ready = false
  assert.equal(f.producerState(shot).programCamera, undefined)
  camera.ready = true
  shot.director.moving = true
  assert.equal(f.producerState(shot).programCamera, undefined)
  f.set(session, strip, deliver)
  send(start, 'bar')
  assert.equal(peers.length, 0)
  send(start)
  assert.equal(peers[0].screen, false)
  assert.equal(channels.length, 0)
  await connect(peers[0])
  assert.equal(channels[0].micPipe, 'chosen')
  assert.equal(inputs[0].context.topic, 'Try memory')
  assert.equal(feed.producer.status, 'Listening')
  assert.equal(feed.producer.listening, true)
  const follow = (token, from = 'panels') => f.stripEvent({ event: 'page', data: { type: 'followVoice', token } }, from)
  follow(17, 'bar')
  peers[0].callbacks.hostSpeech('Ignore', true)
  assert.deepEqual(privateMessages, [])
  follow(23)
  peers[0].callbacks.hostSpeech('Spoken fragment', false)
  assert.equal(privateMessages.length, 1)
  const message = privateMessages[0]
  assert.deepEqual(message, {
    op: 'post',
    data: { type: 'hostSpeech', token: 23, text: 'Spoken fragment', boundary: true, at: message.data.at },
  })
  assert.ok(Number.isSafeInteger(message.data.at))
  assert.doesNotMatch(JSON.stringify({ inputs, feed, commands }), /Spoken fragment/)
  follow(0)
  peers[0].callbacks.hostSpeech('Ignore again', true)
  assert.equal(privateMessages.length, 1)
  assert.equal(peers.length, 1)
  assert.equal(inputs.length, 1)
  channels[0].onPCM('AQID')
  assert.deepEqual(peers[0].pcm, ['AQID'])
  const first = commands[0].id
  assert.equal(await session.producer.reply({ type: 'offer', id: first, sdp: sdp(peers[0]) }), null)
  assert.equal(frames.length, 0)
  send({ type: 'screen', on: true })
  assert.ok(peers[0].closed)
  assert.ok(channels[0].stopped)
  assert.ok(inputs[0].signal.aborted)
  assert.equal(peers[1].screen, true)
  assert.equal(await session.producer.reply({ type: 'offer', id: first, sdp: sdp(peers[1]) }), null)
  assert.equal(inputs.length, 1)
  await connect(peers[1])
  assert.equal(frames[0].pout, 'cropped')
  assert.deepEqual(frames[0].masks, [session.pip.rect])
  frames[0].resolve('data:image/jpeg;base64,abc')
  await Promise.resolve()
  assert.deepEqual(peers[1].frames, ['data:image/jpeg;base64,abc'])
  f.addChat(session, [{ id: '1', text: 'Which model?', at: Date.now(), author: 'someone' }])
  await wait(60)
  assert.deepEqual(peers[1].contexts.at(-1).chat, [{ id: '1', text: 'Which model?' }])
  peers[1].callbacks.cue({ kind: 'chat', text: 'Check the second run.' })
  await wait(60)
  assert.equal(feed.producer.cues[0].text, 'Check the second run.')
  assert.doesNotMatch(JSON.stringify({ inputs, commands, feed }), /Private draft|test-only/)
  assert.ok(feed.producer.cost > 0)
  settings.mixer.mic.muted = true
  f.pushStrip()
  assert.ok(peers[1].closed)
  assert.ok(channels[1].stopped)
  channels[1].onPCM('AQID')
  assert.deepEqual(peers[1].pcm, [])
  assert.equal(feed.producer.active, false)
  assert.deepEqual(feed.producer.cues, [])
  settings.mixer.mic.muted = false
  f.pushStrip()
  const pending = peers[2].callbacks.exchange(sdp(peers[2]))
  f.breaks.add(projectId)
  f.pushStrip()
  await assert.rejects(pending)
  assert.ok(peers[2].closed)
  assert.ok(inputs[2].signal.aborted)
  f.breaks.delete(projectId)
  f.pushStrip()
  const spent = feed.producer.cost
  session.cropRight = null
  f.pushStrip()
  assert.ok(peers[3].closed)
  assert.equal(feed.producer, undefined)
  session.cropRight = 880
  f.pushStrip()
  assert.equal(feed.producer.cost, spent)
  assert.deepEqual(feed.producer.agenda, agenda)
  await connect(peers[4])
  peers[4].callbacks.status('closed')
  assert.ok(peers[4].closed)
  assert.equal(peers[5].closed, false)
  await connect(peers[5])
  f.producerDisconnected()
  assert.ok(peers[5].closed)
  assert.ok(channels.at(-1).stopped)
  f.pushStrip()
  assert.equal(feed.producer.enabled, false)
  assert.match(feed.producer.status, /disconnected/)
  send(start)
  session.producer.dispose()
  assert.ok(peers.at(-1).closed)
  session.producer = undefined
  f.pushStrip()
  assert.equal(feed.producer.enabled, false)
  assert.deepEqual(feed.producer.agenda, { topics: agenda.topics, current: 0, done: [false, false] })
  session.producer.dispose()
  session.producer = undefined
  session.producerPlan.playlist = 'Revised plan'
  f.pushStrip()
  assert.deepEqual(feed.producer.agenda.topics, ['Revised plan'])

  // A stalled screen relay should not leave a paid video session running.
  send({ type: 'screen', on: true })
  send(start)
  await connect(peers.at(-1))
  for (let i = 0; i < 4; i++) {
    const pending = i ? f.sample() : Promise.resolve()
    frames.at(-1).resolve(null)
    await pending
  }
  f.pushStrip()
  assert.equal(feed.producer.screenAvailable, false)
  assert.equal(peers.at(-1).screen, false)
  await connect(peers.at(-1))
  channels.at(-1).onPCM('AQID')
  assert.deepEqual(peers.at(-1).pcm, ['AQID'])
  send({ type: 'screen', on: false })
  assert.equal(feed.producer.status, 'Listening')
  send({ type: 'screen', on: true })
  assert.equal(peers.at(-1).screen, true)
})

test('private scripts travel only on lineup changes, privacy recovery and Dynamic page restarts', (t) => {
  const feeds = []
  let safe = true
  let scripts = ['Private script '.repeat(700)]
  const session = {
    projectId,
    phase: 'live',
    stats: {},
    chat: [],
    strip: {},
    producer: {
      sync: () => (safe ? { guided: { scripts, phase: 'ready' } } : undefined),
    },
  }
  f.set(session, {
    panelsUp: () => true,
    post: (value) => feeds.push(value),
    send: () => {},
  })
  t.after(() => f.set(null, null))
  f.pushStrip()
  assert.equal(feeds[0].producer.guided.scripts, scripts)
  f.pushStrip()
  assert.equal(feeds.length, 1)
  session.chat = [{ id: 'm', text: 'Hello', at: Date.now(), author: 'Someone' }]
  f.pushStrip()
  assert.equal(feeds[1].producer.guided.scripts, undefined)
  scripts = ['A revised script']
  f.pushStrip()
  assert.equal(feeds[2].producer.guided.scripts, scripts)
  safe = false
  f.pushStrip()
  assert.equal(feeds[3].producer, undefined)
  safe = true
  f.pushStrip()
  assert.equal(feeds[4].producer.guided.scripts, scripts)
  f.stripEvent({ event: 'page', data: { type: 'ready' } }, 'panels')
  assert.equal(feeds[5].producer.guided.scripts, scripts)
  f.pushStrip()
  assert.equal(feeds.length, 6)
})

test('Lineup uses the real local Planner store and loads the saved stream without publishing', async () => {
  const project = { id: 'planner-test', path: dir }
  const dispatch = f.studioLineup(project, () => true)
  const { revision } = dispatch({ op: 'load' })
  const show = { title: 'Desk setup', description: 'Public summary', at: Date.now() }
  const segments = [{ topic: 'Headsets', target: '@camera', minutes: 12, script: 'Private cue' }]
  const request = { op: 'save', show, revision, segments }
  const created = dispatch(request)
  assert.equal(created.ok, true)
  assert.equal(dispatch(request).ok, false)
  const file = f.showFile(project.id)
  const disk = fs.readFileSync(file, 'utf8')
  assert.deepEqual(JSON.parse(disk).plans, [created.plan])
  assert.doesNotMatch(disk, /Private cue|Headsets|@camera/)
  f.shows.delete(project.id)
  const read = () => dispatch({ op: 'load', planId: created.planId })
  assert.deepEqual(read(), created)
  const edit = {
    ...request,
    planId: created.planId,
    revision: created.revision,
    show: { ...show, title: 'Revised title' },
    segments: [],
  }
  f.planYtBusy.add(project.id)
  assert.equal(dispatch(edit).ok, false)
  f.planYtBusy.delete(project.id)
  // Block the temporary write. Neither the visible Planner nor the private
  // script should change if the project file cannot be committed.
  fs.mkdirSync(file + '.tmp')
  assert.equal(dispatch(edit).ok, false)
  assert.deepEqual(read(), created)
  assert.equal(fs.readFileSync(file, 'utf8'), disk)
  fs.rmdirSync(file + '.tmp')
  const updated = dispatch({ ...edit, segments })
  assert.equal(updated.ok, true)
  assert.equal(updated.planId, created.planId)
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).plans, [updated.plan])
  const previous = { id: 'old_1234567', title: 'Different event', at: show.at }
  const earlier = f.showOf(project.id)
  earlier.extras.planId = 'previous'
  earlier.extras.useBroadcast = previous
  // A stale request must never silently pick another show on the same day.
  assert.equal((await f.loadPlan(project, 'gone')).ok, false)
  assert.deepEqual(f.showOf(project.id).extras.useBroadcast, previous)
  assert.equal((await f.loadPlan(project, updated.planId)).ok, true)
  assert.equal(f.studioOf(project.id).saved.meta.title, 'Revised title')
  assert.equal(f.showOf(project.id).extras.planId, updated.planId)
  assert.equal(f.showOf(project.id).extras.useBroadcast, null)
  assert.deepEqual(read().segments, segments)
  await wait(60)
})
