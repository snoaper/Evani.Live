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
async function windowsStudio(t) {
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
                .replace(/(export function cameraCapture\(sourceId:.*\{\n)/, '$1 return fakeCamera(sourceId,o)\n')
                .replace(/(export function cameraPairCapture\(primary:.*\{\n)/, '$1 return fakeCamera(primary,o,secondary)\n') +
              "\nwebcams = ['Test camera', 'Second camera', 'Spare']\n",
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
          studioOf, directorInputs, sceneOp, setOptions, setSource, takeBreak, setLayout, startCapture,
          deckFor, stripAct, stripSceneTools, stripActionOf, sceneViewOf, defaultsOf,
          reopen(id) { studios.delete(id); return studioOf(id).saved }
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
  const fakeCamera = (id, opts, second) => {
    const c = { id, opts, second, proc: spawn(), stopped: false }
    camera.push(c)
    return { proc: c.proc, stop() { c.stopped = true } }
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
  const project = selectProject(dir)
  const { id: projectId } = project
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
  return { fixture, studio, project, session, camera, cameraId, screens, commands, audio, choices, manual, cleanLayout, webcamSourceId }
}

test('a Windows director host shot uses the approved video relay, preserves the microphone and restores the cropped desktop', async (t) => {
  const { fixture, studio, session, camera, cameraId, screens, commands, audio, choices, manual } = await windowsStudio(t)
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

test('Windows Two cameras owns one relay, switches with the same primary, and never opens a desktop or another mic', async (t) => {
  const { fixture, studio, project, session, camera, cameraId, screens, commands, audio, cleanLayout, webcamSourceId } = await windowsStudio(t)
  const second = webcamSourceId('Second camera')
  const spare = webcamSourceId('Spare')
  const pair = { op: 'pair', id: second }
  const act = op => fixture.sceneOp(project, op)
  const choose = id => act({ op: 'pick', id })
  const saved = studio.saved
  saved.sourceId = 'screen:123'
  saved.scenes[0].layout = cleanLayout({ camera: { sourceId: cameraId } })
  saved.scenes.push({
    id: 'camera-only', name: 'Camera only', share: null, hotkey: null,
    layout: cleanLayout({ camera: { sourceId: cameraId, on: true } }),
  })
  const hide = { hiddenCameras: [{ title: 'Second camera', group: 'This PC' }] }
  for (const id of [cameraId, 'screen:123', 'phone:abc:0', webcamSourceId('Unplugged')]) {
    assert.equal((await act({ op: 'pair', id })).ok, false)
  }
  saved.settings.hiddenCameras = hide.hiddenCameras
  assert.equal((await act(pair)).ok, false)
  delete saved.settings.hiddenCameras
  assert.equal(saved.scenes.length, 2)
  assert.equal(camera.length, 0)
  assert.equal((await act(pair)).ok, true)
  assert.equal(saved.sceneId, 'two-cameras')
  assert.equal(saved.sourceId, 'screen:123')
  assert.equal(session.screen.on, false)
  assert.equal(session.sourceId, cameraId)
  assert.equal(camera[0].second, second)
  assert.equal(camera[0].opts.output, 'vin')
  assert.equal('audio' in camera[0].opts, false)
  assert.match(commands.join(''), /overlay@portraitPair -1 enable 1/)
  assert.equal((await fixture.setLayout(project, { camera: { on: false } })).ok, false)
  assert.equal((await fixture.setSource(project, 'test:bars')).ok, false)
  assert.match(fixture.setOptions(project, hide), /Switch away from Two cameras/)
  const d = session.director
  d.act({ type: 'directorSource', id: cameraId, on: true })
  d.act({ type: 'directorSource', id: second, on: true })
  d.act({ type: 'director', mode: 'voice' })
  assert.equal(d.active, true)
  assert.deepEqual(fixture.directorInputs(session).sources, [])
  assert.equal((await act({ op: 'pair', id: spare })).ok, true)
  assert.equal(camera[0].stopped, true)
  assert.equal(camera[1].second, spare)
  assert.equal(saved.scenes.length, 3)
  saved.sourceId = null
  assert.equal((await choose('camera-only')).ok, true)
  assert.equal(camera[1].stopped, true)
  assert.equal(camera[2].id, cameraId)
  assert.equal(camera[2].second, undefined)
  assert.match(commands.join(''), /overlay@portraitPair -1 enable 0/)
  assert.equal((await choose('two-cameras')).ok, true)
  assert.equal(camera[2].stopped, true)
  assert.equal(camera[3].second, spare)
  assert.equal(screens.length, 0)
  camera[3].proc.kill()
  assert.equal(session.lost.what, 'camera')
  assert.equal(session.lost.shows, 'card')
  assert.equal(session.lost.canLast, false)
  assert.equal(session.screen.on, false)
  assert.deepEqual(session.sound, audio)
  assert.equal(screens.every(args => args.includes('-frames:v')), true)
  const reopened = fixture.reopen(project.id)
  assert.equal(reopened.sceneId, 'camera-only')
  assert.equal(reopened.scenes.find(sc => sc.id === 'two-cameras').layout.camera.secondId, spare)
})

test('a late desktop restart cannot interrupt a camera pair, and a break releases both inputs', async (t) => {
  const { fixture, studio, project, session, camera, cameraId, screens, commands, audio, cleanLayout, webcamSourceId } = await windowsStudio(t)
  studio.saved.sourceId = 'screen:123'
  studio.saved.scenes[0].layout = cleanLayout({ camera: { sourceId: cameraId } })
  const original = session.helper.rpc.ask
  let release
  const waiting = new Promise(resolve => { release = resolve })
  session.helper.rpc.ask = async op => op === 'audioState' ? waiting : original(op)
  session.baseBg = session.layout.background
  session.producer.sync = () => {}
  const late = fixture.startCapture(session, 'screen:123')
  const pair = { op: 'pair', id: webcamSourceId('Second camera') }
  assert.equal((await fixture.sceneOp(project, pair)).ok, true)
  release([])
  await late
  session.helper.rpc.ask = original
  assert.equal(session.screen.on, false)
  assert.equal(session.capture, camera[0].proc)
  assert.equal(screens.length, 0)
  await fixture.takeBreak(project, true)
  assert.equal(camera[0].stopped, true)
  assert.equal(session.capture, null)
  assert.match(commands.join(''), /overlay@portraitPair -1 enable 0/)
  assert.equal((await fixture.sceneOp(project, { op: 'pair', id: webcamSourceId('Spare') })).ok, true)
  assert.equal(camera.length, 1)
  await fixture.takeBreak(project, false)
  assert.equal(camera[1].second, webcamSourceId('Spare'))
  assert.equal(session.screen.on, false)
  assert.equal((await fixture.sceneOp(project, { op: 'pick', id: 'main' })).ok, true)
  assert.equal(camera[1].stopped, true)
  assert.equal(session.sourceId, 'screen:123')
  assert.equal(session.screen.on, true)
  assert.deepEqual(session.sound, audio)
})

test('Windows cleanup removes unavailable pairs and starters without disturbing the live Director or guided show', async t => {
  const { fixture, studio, project, session, camera, cameraId, screens, commands, audio } = await windowsStudio(t)
  const saved = studio.saved
  const tools = () => fixture.stripSceneTools(studio).scene
  const view = () => fixture.sceneViewOf(project, studio)
  const remove = id => ({ op: 'remove', id, confirmed: true, revision: view().sceneRevision })
  const act = op => fixture.sceneOp(project, op, 'panel')
  const post = raw => fixture.stripAct(fixture.stripActionOf({ type: 'scene', ...raw }))
  await act({ op: 'standard' })
  saved.scenes.push({ ...saved.scenes[0], id: 'two-cameras', name: 'Missing camera', hotkey: null,
    layout: { ...saved.scenes[0].layout, camera: { on: true, sourceId: cameraId, secondId: '' } } })
  saved.settings.startScene = 'two-cameras'
  saved.settings.introThen = 'screen-only'
  saved.defaults = fixture.defaultsOf(saved, {}, Date.now())
  const d = session.director
  d.act({ type: 'directorSource', id: cameraId, on: true })
  d.act({ type: 'directorSource', id: 'screen:123', on: true })
  d.act({ type: 'director', mode: 'voice' })
  d.command({ origin: 'voice', shot: 'host' })
  await d.idle()
  assert.equal(session.sourceId, cameraId)
  const output = commands.slice()
  const capture = session.capture
  session.guided = { manual() { assert.fail('inactive deletion should not stop the guided show') } }
  const pending = remove('two-cameras')
  assert.equal(tools().revision, pending.revision)
  assert.equal(tools().targets.find(row => row.id === pending.id).canRemove, true)
  assert.equal((await act({ ...pending, confirmed: false })).ok, false)
  assert.equal((await act({ op: 'remove', id: pending.id })).ok, false)
  await act({ op: 'rename', id: pending.id, name: 'Unplugged' })
  assert.equal((await act(pending)).ok, false)
  await post(pending)
  assert.ok(saved.scenes.some(row => row.id === pending.id))
  await post(remove(pending.id))
  assert.equal(saved.scenes.some(row => row.id === pending.id), false)
  assert.equal(saved.settings.startScene, undefined)
  assert.equal((await act(remove('screen-only'))).ok, true)
  assert.equal(saved.settings.introThen, undefined)
  assert.equal(saved.sceneId, 'main')
  assert.equal(session.capture, capture)
  assert.equal(session.sourceId, cameraId)
  assert.equal(session.directorHostReady, true)
  assert.equal(d.active, true)
  assert.equal(camera.length, 1)
  assert.equal(screens.length, 0)
  assert.deepEqual(commands, output)
  assert.deepEqual(session.sound, audio)
  const reopened = fixture.reopen(project.id)
  assert.deepEqual(reopened.scenes.map(s => s.id), ['main', 'screen-camera', 'camera-only'])
  assert.equal(reopened.settings.startScene, undefined)
  assert.equal(reopened.settings.introThen, undefined)
})

test('Windows cleanup rejects an outdated switch, a live pair and the last ordinary scene', async t => {
  const { fixture, studio, project, cameraId, webcamSourceId, cleanLayout } = await windowsStudio(t)
  const { saved } = studio
  const act = op => fixture.sceneOp(project, op, 'panel')
  const tools = () => fixture.stripSceneTools(studio).scene
  const remove = id => ({ op: 'remove', id, confirmed: true, revision: tools().revision })
  saved.sourceId = 'screen:123'
  saved.scenes[0].layout = cleanLayout({ camera: { sourceId: cameraId } })
  await act({ op: 'add', id: 'main', name: 'Duplicate' })
  const id = saved.sceneId
  const stale = remove('main')
  await act({ op: 'pick', id: 'main' })
  assert.equal((await act(stale)).ok, false)
  assert.equal((await act(remove(id))).ok, true)
  assert.equal((await act({ op: 'pair', id: webcamSourceId('Second camera') })).ok, true)
  assert.equal(tools().targets.some(row => row.canRemove), false)
  assert.equal((await act(remove('two-cameras'))).ok, false)
  assert.equal((await act(remove('main'))).ok, false)
  assert.equal(saved.sceneId, 'two-cameras')
  assert.equal(saved.scenes.length, 2)
})

test('Dynamic controls, Project Setup and Studio see one saved scene list and the same camera backgrounds', async t => {
  const { fixture, studio, project, session, cameraId, cleanLayout, webcamSourceId } = await windowsStudio(t)
  const saved = studio.saved
  const second = webcamSourceId('Second camera')
  const view = () => fixture.sceneViewOf(project, studio)
  const deck = () => fixture.deckFor(studio).filter(x => x.id.startsWith('scene:'))
  const tools = () => fixture.stripSceneTools(studio)
  const post = raw => fixture.stripAct(fixture.stripActionOf(raw))
  saved.sourceId = 'screen:123'
  saved.scenes[0].layout = cleanLayout({ camera: { sourceId: cameraId } })
  await fixture.sceneOp(project, { op: 'standard' })
  saved.defaults = fixture.defaultsOf(saved, {}, Date.now())
  const buttons = fixture.deckFor(studio).filter(x => x.kind === 'scene')
  assert.deepEqual(buttons.map(b => b.label), ['Intro', 'Screen + camera', 'Screen only', 'Camera only', 'Break', 'Main'])
  assert.equal(buttons[0].disabled, true)
  session.producer.sync = () => {}
  await fixture.takeBreak(project, true)
  assert.equal(fixture.deckFor(studio).find(b => b.kind === 'scene' && b.active).label, 'Break')
  assert.equal(tools().scene.canAdd, false)
  await fixture.takeBreak(project, false)
  await post({ type: 'scene', op: 'add', id: 'main', name: 'Insert' })
  const id = saved.sceneId
  assert.notEqual(id, 'main')
  assert.equal(tools().scene.name, 'Insert')
  await post({ type: 'scene', op: 'rename', id: 'main', name: 'Stale' })
  assert.equal(tools().scene.name, 'Insert')
  await fixture.sceneOp(project, { op: 'rename', id, name: 'Bench' })
  assert.equal(deck().find(x => x.active).label, 'Bench')
  assert.deepEqual(deck().map(x => x.label), view().scenes.map(x => x.name))
  await post({ type: 'scene', op: 'remove', id, confirmed: true, revision: tools().scene.revision })
  assert.equal(view().scenes.some(x => x.id === id), false)
  await post({ type: 'scene', op: 'rename', id: 'main', name: 'Wide' })
  assert.equal(view().scenes.find(x => x.id === 'main').name, 'Wide')
  const image = 'data:image/jpeg;base64,/9j/AAAA'
  fixture.setOptions(project, { cam: { backgroundLibrary: {
    cameras: { [cameraId]: 0 }, templates: [{ name: 'Office', index: 0 }],
    styles: [{ background: 'replace', backgroundImage: image }]
  } } })
  const bg = { type: 'background', sceneId: 'main', id: cameraId, mode: 'blur' }
  assert.equal(tools().backgrounds[0].template, 'Office')
  assert.doesNotMatch(JSON.stringify(tools()), /base64/)
  await post(bg)
  assert.equal(tools().backgrounds[0].mode, 'blur')
  await post({ ...bg, mode: 'template', name: 'Office' })
  assert.equal(tools().backgrounds[0].template, 'Office')
  await fixture.sceneOp(project, { op: 'pair', id: second })
  assert.equal(tools().scene.canAdd, false)
  assert.equal(tools().scene.canRemove, false)
  await post(bg)
  assert.equal(tools().backgrounds[0].template, 'Office')
  await post({ ...bg, sceneId: 'two-cameras', id: second })
  assert.deepEqual(tools().backgrounds.map(c => c.mode), ['replace', 'blur'])
  assert.equal(session.screen.on, false)
  const reopened = fixture.reopen(project.id)
  assert.equal(reopened.scenes.find(x => x.id === 'main').name, 'Wide')
  assert.equal(reopened.scenes.some(x => x.id === id), false)
})
