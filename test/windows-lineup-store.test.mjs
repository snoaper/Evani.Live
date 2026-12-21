import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { build } from 'esbuild'

// Send the preload's real requests through a simulated Electron channel and
// instantiate the actual Producer with no keys, devices, browser or encoder.
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    export * from './src/main/windowsLineup'
    export { bridge } from './src/preload'
    export { WindowsProducer } from './src/main/windowsProducer'
  `,
  },
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  external: ['electron', './windowsAgenda', './windowsProducerKey', './windowsProducerMedia', './producerModel'],
})
const load = new Function('module', 'require', outputFiles[0].text)
const require = createRequire(import.meta.url)
const digest = (value) => createHash('sha256').update(value).digest('hex')
const link = 'https://example.test/tips?q=private'
const playlist = 'Opening\nDemo | ' + link
const segments = [
  { topic: 'Demo', target: '@link', link, script: 'Only the host can read this.' },
  { topic: 'Opening', target: '@camera', script: 'Private opening' },
  { topic: 'Demo', target: '@screen', script: 'Private screen notes' },
  { topic: 'Wrap-up', target: '@original' },
]

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'evani-lineup-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const folder = join(dir, 'agendas')
  const plans = new Map([
    ['friday', playlist],
    ['saturday', playlist],
  ])
  const state = { offAir: true }
  let dispatch
  const mock = {
    electron: {
      contextBridge: { exposeInMainWorld() {} },
      ipcRenderer: {
        async invoke(channel, request) {
          assert.equal(channel, 'studio:lineup')
          return dispatch(request)
        },
      },
    },
    './windowsProducerKey': { windowsProducerKey: () => '' },
    './windowsAgenda': {
      WindowsAgenda: class {
        sync() {}
        dispose() {}
      },
    },
    './windowsProducerMedia': {},
    './producerModel': {},
  }
  const mod = { exports: {} }
  load(mod, (key) => mock[key] ?? require(key))
  const { bridge, configureWindowsLineup, WindowsProducer, loadWindowsLineup, saveLiveAgenda } = mod.exports
  const select = (project) => {
    dispatch = configureWindowsLineup(
      dir,
      project,
      (id) => plans.get(id),
      () => state.offAir,
    )
  }
  select('project')
  const file = join(folder, digest(JSON.stringify(['project', 'friday'])) + '.json')
  const read = () => bridge.lineup({ op: 'load', planId: 'friday' })
  const save = (revision, rows = segments) => bridge.lineup({ op: 'save', planId: 'friday', revision, segments: rows })
  const live = () => loadWindowsLineup(dir, 'project', 'friday', plans.get('friday'))
  return { dir, folder, file, plans, state, select, read, save, live, bridge, WindowsProducer, saveLiveAgenda }
}

test('Off-air editor seeds the selected plan, guards stale writes and isolates other shows and projects', async (t) => {
  const h = fixture(t)
  const seeded = await h.read()
  assert.deepEqual(seeded.segments, [
    { topic: 'Opening', target: '@keep' },
    { topic: 'Demo', link, target: '@keep' },
  ])
  assert.equal(h.live(), undefined)
  const updated = await h.save(seeded.revision)
  assert.deepEqual(updated.segments, segments)
  assert.deepEqual(h.live(), { segments })
  assert.deepEqual(await h.read(), updated)
  assert.equal((await h.save(seeded.revision, [])).ok, false)
  assert.deepEqual((await h.bridge.lineup({ op: 'load' })).segments, [])
  const sat = await h.bridge.lineup({ op: 'load', planId: 'saturday' })
  assert.deepEqual(sat.segments, seeded.segments)
  assert.notEqual(sat.revision, seeded.revision)
  h.select('another project')
  assert.deepEqual((await h.read()).segments, seeded.segments)
  assert.equal((await h.save(updated.revision)).ok, false)
  h.select('project')
  h.plans.set('friday', 'Changed plan')
  assert.equal((await h.save(updated.revision)).ok, false)
  assert.deepEqual(h.live(), { segments })
  const changed = await h.read()
  assert.deepEqual(changed.segments, segments)
  assert.notEqual(changed.revision, updated.revision)
  assert.equal((await h.save(changed.revision, [])).ok, true)
  assert.deepEqual(h.live(), { segments: [] })
  h.plans.delete('friday')
  assert.equal((await h.read()).ok, false)
})

test('Bridge rejects on-air reads and saves, unsafe inputs, raw source approvals and malformed requests', async (t) => {
  const h = fixture(t)
  const { revision } = await h.read()
  for (const bad of [
    null,
    {},
    { op: 'start' },
    { op: 'load', planId: null },
    { op: 'load', planId: '../another' },
    { op: 'save', planId: 'friday', segments },
  ])
    assert.equal((await h.bridge.lineup(bad)).ok, false)
  for (const rows of [
    null,
    Array(31).fill({ topic: 'Long' }),
    [{}],
    [{ topic: 'a'.repeat(161) }],
    [{ topic: 'Intro', target: 'webcam:secret' }],
    [{ topic: 'Intro', target: '@link' }],
    [{ topic: 'Link', link: 'https://me:password@example.org' }],
    [{ topic: 'Link', link: 'javascript:abc' }],
    [{ topic: 'Link', link: 'https://example.test/?token=secret-placeholder' }],
    [{ topic: 'Script', script: 'a'.repeat(12001) }],
    [{ topic: 'Script', script: 'password: fictional-only' }],
  ])
    assert.equal((await h.save(revision, rows)).ok, false)
  h.state.offAir = false
  assert.equal((await h.read()).ok, false)
  assert.equal((await h.save(revision)).ok, false)
  assert.equal(fs.existsSync(h.folder), false)
  h.state.offAir = true
  const row = { ...segments[0], sourceId: 'screen:123', approved: true, done: true, voice: 'private caption' }
  assert.deepEqual((await h.save(revision, [row])).segments, [segments[0]])
  assert.doesNotMatch(fs.readFileSync(h.file, 'utf8'), /screen:123|approved|done|caption/)
  assert.equal(fs.readdirSync(h.folder).length, 1)
  if (process.platform !== 'win32') assert.equal(fs.statSync(h.file).mode & 0o777, 0o600)
})

test('Off-air lineup reaches the private guided show, survives live reordering and carries no progress or permissions', async (t) => {
  const h = fixture(t)
  await h.save((await h.read()).revision)
  const state = {
    safe: true,
    live: true,
    title: 'Show',
    chat: [],
    rpc: null,
    micPipe: null,
    picture: null,
    guided: { revision: 'one', sources: [] },
  }
  const producer = new h.WindowsProducer(
    h.dir,
    'project',
    { id: 'friday', playlist },
    () => state,
    () => {},
    () => assert.fail('No producer connection'),
  )
  t.after(() => producer.dispose())
  const view = producer.sync()
  assert.deepEqual(
    view.agenda.topics,
    segments.map((s) => s.topic),
  )
  assert.deepEqual(
    view.guided.scripts,
    segments.map((s) => s.script ?? ''),
  )
  assert.deepEqual(
    view.guided.targets,
    segments.map((s) => s.target),
  )
  assert.equal(view.guided.linksReady, false)
  assert.deepEqual(view.guided.sources, [])
  assert.equal(view.active, false)
  state.safe = false
  assert.equal(producer.sync(), undefined)
  state.safe = true
  producer.sync({
    type: 'agenda',
    agenda: { topics: ['Demo', 'New topic', 'Demo'], links: ['', '', link], current: 1, done: [true, false, false] },
  })
  assert.deepEqual(h.live().segments, [segments[2], { topic: 'New topic', target: '@keep' }, segments[0]])
  assert.doesNotMatch(fs.readFileSync(h.file, 'utf8'), /current|done|sources/)
  h.plans.set('friday', 'An unrelated change to the original playlist')
  assert.deepEqual((await h.read()).segments, h.live().segments)
  assert.equal(h.live().segments[0].script, segments[2].script)
})

test('Legacy agenda files retain their links and reset progress, while corrupt data stays untouched', async (t) => {
  const h = fixture(t)
  fs.mkdirSync(h.folder)
  fs.writeFileSync(
    h.file,
    JSON.stringify({ seed: digest(playlist), topics: ['Existing'], links: [link], done: [true] }),
  )
  assert.deepEqual((await h.read()).segments, [{ topic: 'Existing', target: '@keep', link }])
  h.saveLiveAgenda(h.dir, 'project', 'friday', playlist, { topics: ['Next'], done: [false], current: 0 })
  assert.deepEqual(h.live(), { segments: [{ topic: 'Next', target: '@keep' }] })
  h.plans.set('friday', 'Revised list')
  assert.equal(h.live(), undefined)
  assert.deepEqual((await h.read()).segments, [{ topic: 'Revised list', target: '@keep' }])
  fs.writeFileSync(h.file, 'broken private file')
  assert.equal(h.live(), undefined)
  const error = await h.read()
  assert.equal(error.ok, false)
  assert.ok(!error.error.includes(h.dir))
  assert.throws(() => h.saveLiveAgenda(h.dir, 'project', 'friday', playlist, { topics: [], done: [], current: 0 }))
  assert.equal(fs.readFileSync(h.file, 'utf8'), 'broken private file')
})

test('Unplanned streams keep a separate project lineup with full-length scripts and reject cross-plan writes', async (t) => {
  const h = fixture(t)
  const draft = await h.bridge.lineup({ op: 'load' })
  const rows = Array.from({ length: 30 }, (_, i) => ({
    topic: 'Segment ' + (i + 1),
    target: '@keep',
    script: 'é'.repeat(12000),
  }))
  const saved = await h.bridge.lineup({ op: 'save', segments: rows, revision: draft.revision })
  assert.equal(saved.ok, true)
  const reopened = await h.bridge.lineup({ op: 'load' })
  assert.deepEqual(reopened.segments, rows)
  assert.equal((await h.save(reopened.revision)).ok, false)
  assert.equal(h.live(), undefined)
  h.select('another project')
  assert.deepEqual((await h.bridge.lineup({ op: 'load' })).segments, [])
})
