import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evani-home-'))
process.env.VIBEDECK_HEADLESS = '1'
process.env.EVANI_LIVE_TEST_DIR = dir
const outfile = path.join(dir, 'home.cjs')
await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
 export * from './src/renderer/src/components/homeControls'
 export * from './src/main/liveStream'
 export {selectProject} from './src/main/store'
`,
  },
  outfile,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  plugins: [
    {
      name: 'headless',
      setup(b) {
        b.onResolve({ filter: /^electron$/ }, () => ({ path: 'electron', namespace: 'mock' }))
        b.onLoad({ filter: /.*/, namespace: 'mock' }, () => ({
          contents:
            "module.exports={app:{getPath:()=>process.env.EVANI_LIVE_TEST_DIR,getVersion:()=>'test',getAppPath:()=>process.env.EVANI_LIVE_TEST_DIR}}",
        }))
        b.onResolve({ filter: /\?raw$/ }, (a) => ({
          path: path.resolve(a.resolveDir, a.path.slice(0, -4)),
          namespace: 'raw',
        }))
        b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({ contents: fs.readFileSync(a.path), loader: 'text' }))
      },
    },
  ],
})
const studio = createRequire(import.meta.url)(outfile)
test.after(async () => {
  await wait(100)
  fs.rmSync(dir, { recursive: true, force: true })
})
test('real live_control handlers and manual dock share the same state and live:update events', async () => {
  const p = studio.selectProject(dir)
  const messages = []
  studio.setLiveUi({ isDestroyed: () => false, webContents: { send: (event, value) => messages.push([event, value]) } })
  const control = studio.studioTools(p).find((t) => t.name === 'live_control')
  const call = async (steps = []) => {
    const r = await control.call({ steps })
    assert.ok(!r.isError, r.content[0].text)
    return JSON.parse(r.content[0].text).state
  }
  await call([
    { tool: 'live_set_options', args: { mic: true } },
    {
      tool: 'live_mixer',
      args: { mic: { muted: true, volume: 0.6 }, voice: { steady: true, bass: 3 }, duck: { on: true } },
    },
    { tool: 'live_layout', args: { preset: 'cameraCorner' } },
    { tool: 'live_window', args: { page: 'guests' } },
  ])
  assert.ok(messages.some(([event, v]) => event === 'live:navigate' && v === 'guests'))
  await wait(100)
  const snapshot = () => messages.filter(([event]) => event === 'live:update').at(-1)[1]
  const dock = () =>
    studio.homeControls(
      snapshot().settings,
      snapshot().scene.layout,
      (patch) => studio.setOptions(p, patch),
      (patch) => studio.setLayout(p, patch),
    )
  assert.equal(dock().muted, true)
  assert.equal(dock().camera, true)
  dock().toggleMic()
  await dock().toggleCamera()
  const state = await call()
  assert.equal(state.mic, true)
  assert.equal(state.micMuted, false)
  assert.equal(state.micVolume, 0.6)
  assert.equal(state.ducking, true)
  assert.equal(state.voice.steady, true)
  assert.equal(snapshot().settings.mixer.voice.bass, 3)
  await studio.setOptions(p, { mixer: { voice: { bass: -2 } } })
  assert.deepEqual((await call()).voice, { steady: true, bass: -2, mid: 0, treble: 0 })
  assert.equal(state.camera, false)
  await dock().arrange('cameraLeft')
  assert.equal((await call()).layoutPreset, 'cameraLeft')
  const crop = { radius: 25, zoom: 1.25, focusX: 0.2, focusY: 0.5 }
  await call([{ tool: 'live_layout', args: { camera: { crop } } }])
  await wait(100)
  assert.deepEqual(snapshot().scene.layout.camera.crop, crop)
  await studio.setLayout(p, { layout: { camera: { crop: { radius: 48 } } } })
  assert.deepEqual((await call()).cameraFrame.crop, { ...crop, radius: 48 })
  await assert.rejects(control.call({ steps: [{ tool: 'live_layout', args: { camera: { crop: { zoom: 100 } } } }] }))
  await call([
    { tool: 'live_scene', args: { op: 'standard' } },
    { tool: 'live_scene', args: { op: 'pick', id: 'screen-only' } },
    { tool: 'live_set_source', args: { id: 'test:bars' } },
  ])
  await wait(100)
  assert.equal(snapshot().scene.sceneId, 'screen-only')
  assert.equal(snapshot().sourceId, 'test:bars')
  assert.equal(dock().camera, false)
  const details = { title: 'Building a puzzle game with Astra 6.3', description: 'Live AI game development.' }
  const extras = { categoryId: '20', tags: ['puzzle game', 'Astra 6.3'] }
  await call([
    { tool: 'live_set_details', args: details },
    { tool: 'live_show_details', args: extras },
  ])
  await wait(100)
  const inspect = studio.studioTools(p).find((t) => t.name === 'live_studio')
  const report = JSON.parse((await inspect.call({})).content[0].text)
  assert.equal(report.phase, 'idle')
  assert.equal(report.title, details.title)
  assert.equal(report.description, snapshot().meta.description)
  assert.equal(report.categoryId, extras.categoryId)
  assert.deepEqual(report.tags, extras.tags)
  assert.deepEqual(snapshot().show.extras.tags, extras.tags)
  await assert.rejects(control.call({ steps: [{ tool: 'live_go_live', args: {} }] }))
})

test('live_inspect reports the camera effect without sending the local background image', async () => {
  const p = studio.selectProject(dir)
  const backgroundImage = 'data:image/jpeg;base64,/9j/AAAA'
  await studio.setOptions(p, { cam: { background: 'replace', backgroundImage } })
  const inspect = studio.studioTools(p).find((t) => t.name === 'live_inspect')
  const result = await inspect.call({ section: 'settings' })
  assert.ok(!result.isError, result.content[0].text)
  const { cam } = JSON.parse(result.content[0].text).settings
  assert.equal(cam.background, 'replace')
  assert.ok(!('backgroundImage' in cam))
  assert.ok(!result.content[0].text.includes(backgroundImage))
})
