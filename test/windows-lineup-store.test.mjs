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
    export { cleanPlan } from './src/shared/liveShow'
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
const at = Date.parse('2099-12-03T11:00:00Z')
const segments = [
  { topic: 'Demo', target: '@link', link, script: 'Only the host can read this.', minutes: 25 },
  { topic: 'Opening', target: '@camera', script: 'Private opening' },
  { topic: 'Demo', target: '@screen', script: 'Private screen notes' },
  { topic: 'Wrap-up', target: '@original' },
]

function fixture(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'evani-lineup-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const folder = join(dir, 'agendas')
  const plans = new Map()
  const state = { offAir: true, fail: false }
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
  const { bridge, configureWindowsLineup, WindowsProducer, loadWindowsLineup, saveLiveAgenda, cleanPlan } = mod.exports
  for (const id of ['friday', 'saturday']) plans.set(id, cleanPlan({ id, title: id, at, playlist }))
  const select = (project) => {
    dispatch = configureWindowsLineup(
      dir,
      project,
      {
        plans: () => [...plans.values()],
        save: (plan) => {
          if (state.fail) throw new Error('disk full')
          plans.set(plan.id, plan)
        },
      },
      () => state.offAir,
    )
  }
  select('project')
  const file = join(folder, digest(JSON.stringify(['project', 'friday'])) + '.json')
  const read = () => bridge.lineup({ op: 'load', planId: 'friday' })
  const save = (revision, rows = segments) => bridge.lineup({ op: 'save', planId: 'friday', revision, segments: rows })
  const live = () => loadWindowsLineup(dir, 'project', 'friday', plans.get('friday').playlist)
  return {
    dir,
    folder,
    file,
    plans,
    state,
    select,
    read,
    save,
    live,
    bridge,
    WindowsProducer,
    saveLiveAgenda,
    loadWindowsLineup,
  }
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
  h.plans.get('friday').playlist = 'Changed plan'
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
  h.plans.get('friday').playlist = 'An unrelated change to the original playlist'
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
  h.plans.get('friday').playlist = 'Revised list'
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

test('A dated first save creates exactly one local plan, then edits by ID and keeps production details private', async (t) => {
  const h = fixture(t)
  const { lineup } = h.bridge
  const draft = await lineup({ op: 'load' })
  assert.deepEqual(draft.show, { title: '', description: '' })
  const show = { title: 'Morning show', description: 'First line\nSecond line' }
  const saved = await lineup({ op: 'save', show, revision: draft.revision, segments })
  assert.equal(saved.ok, true)
  assert.equal(saved.planId, undefined)
  assert.equal(h.plans.size, 2)
  assert.deepEqual(await lineup({ op: 'load' }), saved)
  const request = {
    op: 'save',
    revision: saved.revision,
    segments,
    show: { ...show, at, broadcastId: 'made-up', privacy: 'public', notes: 'Private', yt: {}, confirmed: true },
  }
  const planned = await lineup(request)
  assert.equal(planned.ok, true)
  assert.match(planned.planId, /^plan-/)
  assert.deepEqual(planned.show, { ...show, at })
  assert.equal(planned.planId, planned.plan.id)
  assert.deepEqual(planned.plan, h.plans.get(planned.planId))
  assert.equal(planned.plan.broadcastId, null)
  assert.equal(planned.plan.privacy, null)
  assert.equal(planned.plan.yt, null)
  assert.doesNotMatch(JSON.stringify(planned.plan), /made-up|Private|@link|host can read|example.test|minutes/)
  assert.deepEqual(h.loadWindowsLineup(h.dir, 'project', planned.planId, ''), { segments })
  assert.deepEqual(await lineup({ op: 'load', planId: planned.planId }), planned)
  assert.equal((await lineup(request)).ok, false)
  assert.equal((await lineup({ ...request, revision: (await lineup({ op: 'load' })).revision })).ok, false)
  assert.equal(h.plans.size, 3)
  const changed = await lineup({
    op: 'save',
    revision: planned.revision,
    planId: planned.planId,
    show: { ...show, title: 'Revised', at: at + 60_000 },
    segments: [...segments].reverse(),
  })
  assert.equal(changed.planId, planned.planId)
  assert.equal(changed.plan.at, at + 60_000)
  assert.equal(changed.plan.title, 'Revised')
  assert.deepEqual(changed.segments, [...segments].reverse())
  assert.equal(h.plans.size, 3)
  assert.deepEqual(await lineup({ op: 'load', planId: planned.planId }), changed)
})

test('Linked edits preserve the sent event, local settings, original playlist and curated order', async (t) => {
  const h = fixture(t)
  const plan = h.plans.get('friday')
  Object.assign(plan, {
    scene: 'intro',
    thumbnail: 'live/gallery/selected.jpg',
    scriptId: 'intro',
    notes: 'Original notes',
    tags: ['stream'],
    privacy: 'private',
    broadcastId: 'event_12345',
    prevBroadcastId: 'old_1234567',
    yt: { title: plan.title, description: plan.description, at, privacy: 'private', thumb: null, sentAt: at - 3600000 },
  })
  const old = await h.read()
  plan.description = 'Planner changed while editor was open'
  const show = { title: 'New private plan', description: 'Changed description', at: at + 900_000 }
  const request = { op: 'save', planId: plan.id, revision: old.revision, segments, show }
  assert.equal((await h.bridge.lineup(request)).ok, false)
  assert.equal(h.live(), undefined)
  const update = await h.bridge.lineup({ ...request, revision: (await h.read()).revision })
  assert.deepEqual(update.plan, { ...plan, ...show })
  assert.deepEqual(update, await h.read())
  assert.deepEqual(h.live(), { segments })
  assert.equal(h.plans.size, 2)
})

test('Invalid date, title, description or segment duration never partly save', async (t) => {
  const h = fixture(t)
  const { revision, show } = await h.read()
  const request = { op: 'save', revision, planId: 'friday', segments, show }
  for (const bad of [
    null,
    {},
    ...[
      { at: null },
      { at: 0 },
      { at: undefined },
      { at: 'Friday' },
      { at: Infinity },
      { at: at + 0.1 },
      { title: '' },
      { title: 'a'.repeat(101) },
      { title: '<title>' },
      { description: 'b'.repeat(5001) },
      { description: 'password: fictional-only' },
    ].map((change) => ({ ...show, ...change })),
  ])
    assert.equal((await h.bridge.lineup({ ...request, show: bad })).ok, false)
  for (const minutes of [-1, 0, '10', NaN, 721, 1.5, null])
    assert.equal((await h.bridge.lineup({ ...request, segments: [{ topic: 'Demo', minutes }] })).ok, false)
  assert.equal(h.live(), undefined)
  assert.equal((await h.read()).revision, revision)
  const rows = [1, 720].map((minutes) => ({ topic: 'Demo', minutes, target: '@keep' }))
  assert.deepEqual((await h.bridge.lineup({ ...request, segments: rows })).segments, rows)
})

test('Storage failure rolls back the private lineup and a full Planner never drops a plan', async (t) => {
  const h = fixture(t)
  const { lineup } = h.bridge
  const previous = await h.save((await h.read()).revision)
  const show = { title: 'Another stream', description: '', at }
  const request = { op: 'save', show, revision: previous.revision, segments: [], planId: 'friday' }
  h.state.fail = true
  assert.equal((await lineup(request)).ok, false)
  assert.deepEqual(await h.read(), previous)
  const create = () =>
    lineup({ op: 'load' }).then(({ revision }) => lineup({ ...request, revision, planId: undefined }))
  assert.equal((await create()).ok, false)
  assert.equal(fs.readdirSync(h.folder).length, 1)
  assert.equal(h.plans.size, 2)
  h.state.fail = false
  for (let i = 0; i < 198; i++) h.plans.set('plan-' + i, { ...previous.plan, id: 'plan-' + i })
  assert.equal((await create()).ok, false)
  assert.equal(h.plans.size, 200)
  assert.equal((await lineup(request)).ok, true)
})
