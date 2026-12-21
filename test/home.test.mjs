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
 export {configureWindowsSpeakingProfile, windowsSpeakingProfile} from './src/main/windowsSpeakingProfile'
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
        // Drive the real private live:answer handler without registering any
        // native shortcuts or performing Electron startup recovery.
        b.onLoad({ filter: /[\\/]main[\\/]liveStream\.ts$/ }, (a) => ({
          loader: 'ts',
          contents:
            fs.readFileSync(a.path, 'utf8') +
            `
            export { answer as testAnswer }
            export function testRecording(pid: string | null) { testProjectId = pid }
          `,
        }))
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
  const backgroundVideo = 'a'.repeat(32) + '.mp4'
  await studio.setOptions(p, { cam: { backgroundLibrary: {
    styles: [{ background: 'replace', backgroundImage }, { background: 'replace', backgroundVideo }],
    cameras: { 'webcam:61': 0 },
    templates: [{ name: 'Local video', index: 1 }],
  } } })
  const updated = (await inspect.call({ section: 'settings' })).content[0].text
  for (const hidden of [backgroundImage, backgroundVideo, 'backgroundLibrary', 'Local video'])
    assert.ok(!updated.includes(hidden))
})

test('live_script speakingProfile waits for a current studio review and never discloses the guide to MCP', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'evani-reviewed-guide-'))
  t.after(() => {
    studio.testRecording(null)
    fs.rmSync(root, { force: true, recursive: true })
  })
  const p = studio.selectProject(dir)
  const updates = []
  studio.setLiveUi({
    isDestroyed: () => false,
    webContents: {
      send: (event, view) => {
        if (event === 'live:update') updates.push(view)
      },
    },
  })
  // The actual desktop also creates the tools before activating the host.
  const tools = studio.studioTools(p)
  const script = tools.find((t) => t.name === 'live_script')
  const inspect = tools.find((t) => t.name === 'live_inspect')
  const query = async (section = 'speakingProfile') => JSON.parse((await inspect.call({ section })).content[0].text)
  const notes = 'Use the private opening greeting.\nMake the next line a question.'
  const propose = (text = notes) => script.call({ action: { op: 'speakingProfile', notes: text } })
  const review = () => studio.liveView(p.id).confirm
  const decide = async (yes) => assert.deepEqual(await studio.testAnswer(p.id, review().id, yes), { ok: true })
  const action = script.inputSchema.properties.action.oneOf.find((s) => s.properties.op.const === 'speakingProfile')
  assert.deepEqual(action.required, ['op', 'notes'])
  assert.equal(action.additionalProperties, false)
  assert.equal(action.properties.notes.maxLength, 1600)
  assert.ok(inspect.inputSchema.properties.section.enum.includes('speakingProfile'))
  assert.deepEqual(await query(), { available: false, configured: false })
  assert.equal((await propose()).isError, true)
  assert.equal(review(), null)
  const settings = studio.configureWindowsSpeakingProfile(root, async () => {
    throw Error('Unexpected picker')
  })
  assert.deepEqual(await query(), { available: true, configured: false })
  await assert.rejects(propose('x'.repeat(1601)))
  await assert.rejects(script.call({ action: { op: 'speakingProfile', notes, path: 'elsewhere' } }))
  assert.equal((await propose('password: privatecredential')).isError, true)
  assert.equal(review(), null)
  const queued = await propose()
  assert.match(queued.content[0].text, /awaiting your review/i)
  assert.equal(studio.windowsSpeakingProfile(), undefined)
  assert.equal((await propose()).isError, true)
  await wait(100)
  const card = updates.at(-1).confirm
  assert.equal(card.kind, 'studioAction')
  assert.equal(card.yes, 'Apply')
  assert.equal(card.no, 'Cancel')
  assert.deepEqual(card.detail, notes.split('\n'))
  assert.deepEqual(await query(), { available: false, configured: false })
  assert.deepEqual((await query('review')).pending.detail, [])
  await decide(false)
  assert.equal(studio.windowsSpeakingProfile(), undefined)
  assert.doesNotMatch(JSON.stringify(await query('review')), /private opening/)
  await propose()
  await decide(true)
  assert.deepEqual(studio.windowsSpeakingProfile(), { notes })
  assert.deepEqual(await query(), { available: true, configured: true })
  assert.doesNotMatch(JSON.stringify(await query('review')), /private opening/)
  assert.equal((await studio.testAnswer(p.id, card.id, true)).ok, false)
  await propose('This stale review must not override local edits.')
  const local = { notes: 'Keep my newer edits.' }
  await settings({ action: 'save', ...local })
  await decide(true)
  assert.deepEqual(studio.windowsSpeakingProfile(), local)
  await propose()
  studio.testRecording(p.id)
  await decide(true)
  assert.deepEqual(studio.windowsSpeakingProfile(), local)
  assert.deepEqual(await query(), { available: false, configured: true })
  assert.equal((await propose()).isError, true)
  assert.equal(review(), null)
})
