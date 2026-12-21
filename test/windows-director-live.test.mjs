import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'esbuild'

// Only synthetic devices. Exercise the real live capture handoff, stack,
// graphic filters and USB/webcam relay isolation with in-memory children.
test('a Windows director host shot uses the approved video relay, preserves the microphone and restores the cropped desktop', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evani-win-director-'))
  process.env.VIBEDECK_HEADLESS = '1'
  process.env.EVANI_LIVE_TEST_DIR = dir
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  const b = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents:
        "export { fixture } from './src/main/liveStream'; export {selectProject} from './src/main/store'; export {cleanLayout} from './src/shared/liveLayout'; export {webcamSourceId} from './src/shared/phoneCam'",
    },
    write: false,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    external: ['electron'],
    plugins: [
      {
        name: 'offline-director',
        setup(b) {
          b.onResolve({ filter: /\?raw$/ }, (a) => ({
            path: path.resolve(a.resolveDir, a.path.slice(0, -4)),
            namespace: 'raw',
          }))
          b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path), loader: 'text' }))
          b.onLoad({ filter: /[\\/]main[\\/]phoneCam\.ts$/ }, (a) => ({
            loader: 'ts',
            contents:
              fs
                .readFileSync(a.path, 'utf8')
                .replace(/(export function cameraCapture\(sourceId:.*\{\n)/, '$1 return fakeCamera(sourceId,o)\n') +
              "\nwebcams = ['Test camera']\n",
          }))
          b.onLoad({ filter: /[\\/]main[\\/]liveStream\.ts$/ }, (a) => ({
            loader: 'ts',
            contents:
              fs.readFileSync(a.path, 'utf8') +
              `
        export const fixture = {
          set(l, monitor) {
            live=l; ffmpegPath='/fake/ffmpeg'; monitorList=[monitor]
            sources = sourcesFrom(monitorList,[])
            stripRun = { barUp:()=>true, panelsExcluded:()=>true }
            l.producer = { readyToDirect:()=>true }
            connectDirector(l)
          },
          done() { live=null; clearTimeout(emitTimer); stripRun=null },
          studioOf, directorInputs
        }
        `,
          }))
        },
      },
    ],
  })
  const spawn = () =>
    Object.assign(new EventEmitter(), {
      exitCode: null,
      signalCode: null,
      stderr: new EventEmitter(),
      kill() {
        this.exitCode = 0
        this.emit('exit', 0)
      },
    })
  const camera = [],
    screens = [],
    commands = []
  const fakeCamera = (id, opts) => {
    camera.push({ id, opts })
    return { proc: spawn(), stop() {} }
  }
  const fake = {
    spawn(file, args) {
      assert.equal(file, '/fake/ffmpeg')
      screens.push(args)
      const proc = spawn()
      if (args.includes('-frames:v')) queueMicrotask(() => proc.kill())
      return proc
    },
  }
  const m = {}
  const require = createRequire(import.meta.url)
  new Function('module', 'require', '__dirname', '__filename', 'fakeCamera', b.outputFiles[0].text)(
    m,
    (name) => {
      if (name === 'electron') return { app: { getPath: () => dir, getAppPath: () => dir, getVersion: () => 'test' } }
      if (name === 'node:child_process' || name === 'child_process') return fake
      return require(name)
    },
    dir,
    path.join(dir, 'host.cjs'),
    fakeCamera,
  )
  const { fixture, selectProject, cleanLayout, webcamSourceId } = m.exports
  const { id: projectId } = selectProject(dir)
  const studio = fixture.studioOf(projectId)
  const cameraId = webcamSourceId('Test camera')
  const s = studio.saved.settings
  s.mic = true
  s.clock = true
  s.showTagline = true
  const manual = cleanLayout({ background: '#121314', screen: { box: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 } } })
  const monitor = { handle: '123', device: 'test', x: 0, y: 0, width: 3440, height: 1440, primary: true }
  let count = 0
  const rpc = {
    async ask(op) {
      if (op === 'monitors') return [monitor]
      assert.equal(op, 'audioState')
      return [
        { kind: 'video', pipe: 'base', framesIn: ++count },
        { kind: 'video', pipe: 'screen', framesIn: count },
      ]
    },
  }
  const session = {
    projectId,
    sourceId: 'screen:123',
    phase: 'live',
    fps: 30,
    layout: manual,
    listing: { title: 'Fixture' },
    chat: [],
    stats: {},
    stripWant: true,
    strip: { device: 'test', handle: '123', monitor, strip: { x: 2560 } },
    cropRight: 880,
    video: { in: 'vin', out: 'base', width: 1280, height: 720 },
    screen: { on: true, relay: { in: 'sin', out: 'screen', width: 1280, height: 720 } },
    layer: { stacked: true },
    vertical: { graph: true },
    priorities: new Map(),
    timers: [],
    mixerHas: { mic: true },
    micHeardAt: Date.now(),
    helper: { rpc },
    sound: { micPipe: 'original', plan: { mic: { kind: 'pc', on: true } } },
    stream: { ...spawn(), stdin: { write: (c) => commands.push(c) } },
    capture: spawn(),
    taglineFile: path.join(dir, 'tagline'),
  }
  const audio = structuredClone(session.sound)
  const choices = structuredClone(studio.saved)
  fixture.set(session, monitor)
  t.after(() => {
    session.director.dispose()
    session.timers.forEach(clearTimeout)
    fixture.done()
  })
  const d = session.director
  d.act({ type: 'directorSource', id: cameraId, on: true })
  d.act({ type: 'directorSource', id: 'screen:123', on: true })
  d.act({ type: 'director', mode: 'voice' })
  assert.equal(d.active, true)
  d.command({ origin: 'voice', shot: 'host' })
  await d.idle()
  assert.equal(session.sourceId, cameraId)
  assert.equal(session.screen.on, false)
  assert.equal(session.directorHostReady, true)
  assert.equal(camera.length, 1)
  assert.equal(camera[0].opts.output, 'vin')
  assert.equal('audio' in camera[0].opts, false)
  assert.match(commands.join(''), /overlay@directorHost -1 enable 1/)
  assert.match(commands.join(''), /drawtext@portraitClock -1 enable 0/)
  assert.match(commands.join(''), /drawtext@tagline -1 enable 0/)
  const feeds = fixture.directorInputs(session).sources
  assert.equal(feeds.find((x) => x.kind === 'camera').relay.pout, 'base')
  assert.equal(feeds.find((x) => x.kind === 'screen').screen.cropRight, 880)
  d.command({ origin: 'voice', shot: 'back' })
  await d.idle()
  assert.equal(session.sourceId, 'screen:123')
  assert.equal(session.screen.on, true)
  assert.equal(session.directorHostReady, false)
  assert.match(screens.at(-1).join(' '), /crop_right=880/)
  assert.deepEqual(session.layout, manual)
  assert.deepEqual(session.sound, audio)
  assert.deepEqual(studio.saved, choices)
  assert.match(commands.join(''), /overlay@directorHost -1 enable 0/)
  assert.match(commands.join(''), /drawtext@clock -1 enable 1/)
})
