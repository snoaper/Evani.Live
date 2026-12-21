import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSync } from 'esbuild'

const bundle = buildSync({
  entryPoints: ['src/main/windowsVertical.ts'],
  write: false,
  platform: 'node',
  bundle: true,
  format: 'cjs',
})
const mod = { exports: {} }
import { createRequire } from 'node:module'
new Function('module', 'require', bundle.outputFiles[0].text)(mod, createRequire(import.meta.url))
const { WindowsVerticalPicker, WindowsVerticalReview, redactDestinations, verticalProblem } = mod.exports

const start = '2030-01-02T03:04:05Z'
const portrait = { crop: 0.6, x: 0.3, y: 0.7, camera: { x: 0.3, y: 0.4, w: 0.5, h: 0.25 } }
const feed = (id, name) => ({
  id,
  cdn: { ingestionInfo: { rtmpsIngestionAddress: 'rtmps://a.rtmps.youtube.com/live2', streamName: 'secret-' + id } },
  snippet: { channelId: 'owner', title: name },
  contentDetails: { isReusable: true },
  status: { streamStatus: 'ready', healthStatus: { status: 'noData' } },
})
const broadcast = (id, binding = 'wide') => ({
  id,
  snippet: { channelId: 'owner', title: 'Review', scheduledStartTime: start },
  status: { lifeCycleStatus: 'ready', privacyStatus: 'private', madeForKids: false },
  contentDetails: { boundStreamId: binding, enableAutoStart: true },
})
function fixture() {
  const b = broadcast('event')
  const wide = feed('wide', 'Main')
  const vertical = feed('portrait', 'Phone')
  const state = {
    b,
    wide,
    vertical,
    active: [],
    upcoming: [b],
    feeds: [wide, vertical],
    current: true,
    owner: 'owner',
    calls: [],
  }
  const client = {
    token: async () => 'fake-offline',
    fetch: async (url, init) => {
      const u = new URL(url)
      state.calls.push({ method: init.method, name: u.pathname })
      assert.equal(init.method, 'GET')
      if (u.pathname.endsWith('/channels')) return Response.json({ items: [{ id: state.owner }] })
      const id = u.searchParams.get('id')
      if (u.pathname.endsWith('/liveBroadcasts')) {
        const list = id ? [state.b] : state[u.searchParams.get('broadcastStatus')]
        return Response.json({ items: list })
      }
      assert.ok(u.pathname.endsWith('/liveStreams'))
      return Response.json({ items: id ? state.feeds.filter((x) => x.id === id) : state.feeds })
    },
  }
  state.identity = {
    channelId: 'owner',
    current: () => state.current,
    privacy: 'private',
    madeForKids: false,
  }
  state.client = client
  state.picker = new WindowsVerticalPicker(client, state.identity)
  state.review = new WindowsVerticalReview(client, {
    ...state.identity,
    event: { id: 'event', title: 'Review', at: Date.parse(start) },
  })
  state.choice = async () => {
    const [option] = await state.review.options()
    return { mode: 'custom', confirmed: true, streamId: option.id, portrait }
  }
  return state
}

test('Stream now entries sort first, preserve the reviewed event and never create or rebind a stream', async () => {
  for (const instant of [null, '1970-01-01T00:00:00Z']) {
    const s = fixture()
    s.b.snippet.scheduledStartTime = instant
    s.b.snippet.description = 'Existing Studio copy'
    s.upcoming.unshift(broadcast('scheduled', 'other'))
    await assert.rejects(s.picker.pick('event'))
    const choices = await s.picker.list()
    assert.deepEqual(
      choices.map((b) => b.at),
      [null, Date.parse(start)],
    )
    assert.equal(choices[0].ready, true)
    assert.doesNotMatch(JSON.stringify(choices), /assigned|secret-|boundStreamId|Existing Studio copy/)
    const pick = await s.picker.pick('event')
    assert.equal(pick.original.description, 'Existing Studio copy')
    s.review = new WindowsVerticalReview(s.client, { ...s.identity, ...pick })
    const selected = await s.choice()
    const run = await s.review.confirm(selected)
    assert.equal(run.event.id, 'event')
    assert.equal(run.primary.id, 'wide')
    assert.equal(run.secondaryId, 'portrait')
    s.b.snippet.title = 'New title'
    await assert.rejects(s.review.confirm(selected))
    await assert.rejects(s.picker.pick('event'))
    s.b.snippet.scheduledStartTime = start
    await assert.rejects(run.verify(false))
    assert.ok(s.calls.every((call) => call.method === 'GET'))
  }
})

const directId = 'Studio-ID_1'
function missingEvent() {
  const s = fixture()
  s.b.id = directId
  s.upcoming = []
  return s
}

test('ID lookup can review a waiting event absent from the calendar without creating or replacing it', async () => {
  const s = missingEvent()
  assert.deepEqual(await s.picker.list(), [])
  await assert.rejects(s.picker.pick(directId))
  for (const raw of [
    directId,
    'https://studio.youtube.com/video/' + directId + '/livestreaming',
    'https://www.youtube.com/watch?v=' + directId,
  ]) {
    const [option] = await s.picker.list(raw)
    assert.equal(option.id, directId)
    assert.equal(option.ready, true)
    assert.doesNotMatch(JSON.stringify(option), /secret-|rtmps:|boundStreamId/)
  }
  const picked = await s.picker.pick(directId)
  assert.equal(picked.outsideCalendar, true)
  s.review = new WindowsVerticalReview(s.client, { ...s.identity, ...picked })
  const run = await s.review.confirm(await s.choice())
  assert.equal(run.event.id, directId)
  assert.equal(run.event.privacy, 'private')
  assert.equal(run.secondaryId, 'portrait')
  s.upcoming.push(s.b)
  await run.verify(false)
  s.upcoming.push(broadcast('another', 'wide'))
  await assert.rejects(run.verify(false))
  assert.ok(s.calls.every((call) => call.method === 'GET'))
})

test('direct lookup validates the exact ID and channel and never reuses a stale selection', async () => {
  const s = missingEvent()
  for (const input of ['', null, {}, 'https://example.test/video/' + directId, 'rtmps://example.test/live2/secret']) {
    await assert.rejects(s.picker.list(input), /Paste/)
  }
  assert.equal(s.calls.length, 0)
  await assert.rejects(s.picker.list('NotThis-ID2'), /wasn’t found/)
  await s.picker.list(directId)
  await s.picker.list()
  await assert.rejects(s.picker.pick(directId))
  s.b.snippet.channelId = 'another'
  await assert.rejects(s.picker.list(directId), /wasn’t found/)
  s.b.snippet.channelId = 'owner'
  s.b.status.lifeCycleStatus = 'complete'
  await assert.rejects(s.picker.list(directId), /no longer waiting/)
  s.b.status.lifeCycleStatus = 'ready'
  await s.picker.list(directId)
  s.owner = 'another'
  await assert.rejects(s.picker.pick(directId), /channel/)
})

test('a reconnect to a directly selected event stays on its original channel, visibility and audience', async () => {
  const s = missingEvent()
  await s.picker.list(directId)
  const picked = await s.picker.pick(directId)
  s.review = new WindowsVerticalReview(s.client, { ...s.identity, ...picked })
  const run = await s.review.confirm(await s.choice())
  s.b.status.lifeCycleStatus = 'live'
  s.active.push(s.b)
  await run.verify(true)
  s.owner = 'different'
  await assert.rejects(run.verify(true))
  s.owner = 'owner'
  s.b.status.privacyStatus = 'public'
  await assert.rejects(run.verify(true))
  s.b.status.privacyStatus = 'private'
  s.b.status.madeForKids = true
  await assert.rejects(run.verify(true))
})

test('failed reads remain distinct from an empty calendar and redact raw YouTube errors', async () => {
  for (const [status, reason, pattern] of [
    [401, 'authError', /Reconnect/],
    [403, 'quotaExceeded', /request limit/],
    [404, 'liveBroadcastNotFound', /could not find/],
  ]) {
    const s = missingEvent()
    s.client.fetch = async () => Response.json({ error: { message: 'secret-key', errors: [{ reason }] } }, { status })
    await assert.rejects(s.picker.list(directId), (e) => {
      assert.match(verticalProblem(e), pattern)
      assert.doesNotMatch(verticalProblem(e), /secret-key/)
      return true
    })
  }
})

test('direct lookup cannot skip active assignments, visibility, audience or idle key checks', async () => {
  for (const change of [
    (s) => {
      s.active.push(s.b)
    },
    (s) => {
      s.active.push(broadcast('other', 'wide'))
    },
    (s) => {
      s.upcoming.push(broadcast('other', 'wide'))
    },
    (s) => {
      s.upcoming.push(broadcast(directId, 'another'))
    },
    (s) => {
      s.b.status.privacyStatus = 'public'
    },
    (s) => {
      s.b.status.madeForKids = true
    },
    (s) => {
      s.b.contentDetails.enableAutoStart = false
    },
    (s) => {
      s.wide.status.streamStatus = 'active'
    },
  ]) {
    const s = missingEvent()
    change(s)
    await s.picker.list(directId)
    await assert.rejects(s.picker.pick(directId), String(change))
  }
  for (const change of [
    (s) => {
      s.owner = 'another'
    },
    (s) => {
      s.current = false
    },
    (s) => {
      s.b.status.privacyStatus = 'public'
    },
    (s) => {
      s.b.status.madeForKids = true
    },
    (s) => {
      s.active.push(broadcast('other', 'portrait'))
    },
    (s) => {
      s.upcoming.push(broadcast('other', 'portrait'))
    },
    (s) => {
      s.active.push(broadcast('other', 'wide'))
    },
    (s) => {
      s.vertical.status.streamStatus = 'active'
    },
    (s) => {
      s.vertical.cdn.ingestionInfo.streamName = 'secret-wide'
    },
  ]) {
    const s = missingEvent()
    await s.picker.list(directId)
    const picked = await s.picker.pick(directId)
    s.review = new WindowsVerticalReview(s.client, { ...s.identity, ...picked })
    const selection = await s.choice()
    const run = await s.review.confirm(selection)
    change(s)
    await assert.rejects(s.review.confirm(selection), String(change))
    await assert.rejects(run.verify(false), String(change))
  }
})

test('Windows uses the existing wide destination for Studio Fit and Crop without a second encoder', async () => {
  for (const mode of ['fit', 'center']) {
    const s = fixture()
    const run = await s.review.confirm({ mode, confirmed: true })
    assert.equal(run.event.id, 'event')
    assert.equal(run.primary.id, 'wide')
    assert.equal(run.view().mode, mode)
    assert.equal(run.start(), undefined)
    assert.equal(run.graph, false)
    assert.ok(s.calls.every((call) => call.method === 'GET'))
  }
})

test('custom layout pins the selected secondary destination and filters all key material out of IPC and logs', async () => {
  const s = fixture()
  s.feeds.push(feed('second', 'secret-wide'))
  const options = await s.review.options()
  assert.deepEqual(
    options.map((x) => x.title),
    ['Phone', 'Untitled encoder'],
  )
  assert.doesNotMatch(JSON.stringify(options), /rtmps:|secret-|portrait|fake-offline/)
  const run = await s.review.confirm({ mode: 'custom', confirmed: true, streamId: options[0].id, portrait })
  const camera = { w: 450, h: 200 }
  const p = run.start(camera)
  assert.equal(p.mode, 'custom')
  assert.deepEqual(p.layout, portrait)
  assert.deepEqual(p.camera, camera)
  assert.match(p.output, /secret-portrait$/)
  assert.notEqual(p.output, run.primary.ingestUrl)
  assert.doesNotMatch(JSON.stringify(run.view()), /secret-|rtmps:|portrait/)
  assert.doesNotMatch(
    redactDestinations(
      [p.output, run.primary.ingestUrl, 'secret-wide', 'secret-portrait'].join(' '),
      run.primary.ingestUrl,
      p.output,
    ),
    /rtmps:|secret-/,
  )
  assert.doesNotMatch(verticalProblem(new Error(p.output)), /secret-|rtmps:/)
  run.status(undefined)
  assert.match(run.view().issue, /Waiting/)
  const healthy = { id: 'portrait', status: 'active', health: 'good', issues: [], ingestUrl: p.output }
  run.status({ ...healthy, ingestUrl: 'changed' })
  assert.equal(run.view().receiving, false)
  run.status(healthy)
  assert.equal(run.view().receiving, true)
  assert.equal(run.view().issue, undefined)
  run.lost()
  assert.equal(run.view().receiving, false)
  assert.equal(run.graph, true)
  assert.equal(run.secondaryId, undefined)
  assert.equal(run.start(camera), undefined)
  assert.equal(run.graph, false)
  assert.match(run.view().issue, /Widescreen continues/)
})

test('no custom output with stale handles, malformed commands, guessed ids or missing consent', async () => {
  const s = fixture()
  const old = await s.choice()
  const choice = await s.choice()
  for (const raw of [
    old,
    null,
    {},
    { mode: 'center', confirmed: false },
    { ...choice, mode: 'fit' },
    { ...choice, confirmed: false },
    { ...choice, streamId: 'portrait' },
    { ...choice, streamId: 'wide' },
    { ...choice, streamId: 'rtmps://unsafe.invalid/live2/key' },
    { ...choice, portrait: {} },
    { ...choice, portrait: { ...portrait, crop: NaN } },
  ])
    await assert.rejects(s.review.confirm(raw))
})

test('channel, event, key and binding changes fail closed between Review and encoder start', async () => {
  for (const change of [
    (s) => {
      s.current = false
    },
    (s) => {
      s.owner = 'someoneElse'
    },
    (s) => {
      s.b.snippet.channelId = 'someoneElse'
    },
    (s) => {
      s.b.snippet.scheduledStartTime = '2031-02-02T00:00:00Z'
    },
    (s) => {
      s.b.status.lifeCycleStatus = 'complete'
    },
    (s) => {
      s.b.status.privacyStatus = 'public'
    },
    (s) => {
      s.b.status.madeForKids = true
    },
    (s) => {
      s.b.contentDetails.enableAutoStart = false
    },
    (s) => {
      s.b.contentDetails.boundStreamId = 'portrait'
    },
    (s) => {
      s.b.contentDetails.boundStreamId = null
    },
    (s) => {
      s.upcoming = []
    },
    (s) => {
      s.upcoming.push(broadcast('another', 'wide'))
    },
    (s) => {
      s.active.push(broadcast('another', 'portrait'))
    },
    (s) => {
      s.wide.status.streamStatus = 'active'
    },
    (s) => {
      s.wide.cdn.ingestionInfo.streamName = 'rotated-primary'
    },
    (s) => {
      s.vertical.status.healthStatus.status = 'bad'
    },
    (s) => {
      s.vertical.contentDetails.isReusable = false
    },
    (s) => {
      s.vertical.snippet.title = 'Renamed'
    },
    (s) => {
      s.vertical.cdn.ingestionInfo.streamName = 'secret-wide'
    },
    (s) => {
      s.vertical.cdn.ingestionInfo.streamName = 'rotated'
    },
    (s) => {
      s.vertical.cdn.ingestionInfo.rtmpsIngestionAddress = 'rtmps://unsafe.invalid/live2'
    },
    (s) => {
      s.feeds.push(feed('duplicate', 'Phone'))
    },
  ]) {
    const s = fixture()
    const selected = await s.choice()
    change(s)
    await assert.rejects(s.review.confirm(selected), String(change))
  }
})

test('never switch keys on a restart, recover only wide if the vertical key was reassigned', async () => {
  const s = fixture()
  const run = await s.review.confirm(await s.choice())
  s.active.push(s.b)
  s.upcoming = []
  s.b.status.lifeCycleStatus = 'live'
  await assert.rejects(run.verify(false))
  s.wide.status.streamStatus = 'active'
  await assert.rejects(run.verify(true), /Waiting/)
  s.wide.status.streamStatus = 'inactive'
  s.vertical.status.streamStatus = 'active'
  await assert.rejects(run.verify(true), /Waiting/)
  s.vertical.status.streamStatus = 'inactive'
  await run.verify(true)
  assert.ok(run.start())
  s.active.push(broadcast('other', 'portrait'))
  await run.verify(true)
  assert.equal(run.start(), undefined)
  s.wide.cdn.ingestionInfo.streamName = 'different-wide-key'
  await assert.rejects(run.verify(true))
})

// Exercise the real Studio confirmation, FFmpeg argument builder and failure
// handlers with a synthetic child. No real process, device or network.
test('Windows review IPC is single-use, cancels a stale approval and keeps wide after a fragmented secondary failure', async (t) => {
  const { build } = await import('esbuild')
  const fs = await import('node:fs')
  const path = await import('node:path')
  const os = await import('node:os')
  const { EventEmitter } = await import('node:events')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'evani-win-dual-'))
  process.env.VIBEDECK_HEADLESS = '1'
  process.env.EVANI_LIVE_TEST_DIR = dir
  t.after(() => fs.rmSync(dir, { force: true, recursive: true }))
  const b = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      export { host } from './src/main/liveStream'
      export { selectProject } from './src/main/store'
    `,
    },
    write: false,
    platform: 'node',
    format: 'cjs',
    bundle: true,
    external: ['electron'],
    plugins: [
      {
        name: 'windows-vertical-host',
        setup(b) {
          b.onResolve({ filter: /\?raw$/ }, (a) => ({
            path: path.resolve(a.resolveDir, a.path.slice(0, -4)),
            namespace: 'raw',
          }))
          b.onLoad({ filter: /.*/, namespace: 'raw' }, (a) => ({
            contents: fs.readFileSync(a.path, 'utf8'),
            loader: 'text',
          }))
          b.onLoad({ filter: /[\\/]main[\\/]liveStream\.ts$/ }, (a) => ({
            loader: 'ts',
            contents:
              fs.readFileSync(a.path, 'utf8') +
              `
        export const host = {
          ask, answer, verticalOptions, verticalEvents, verticalPick, studioOf, spawnEncoder, coverDesktop,
          logDone:()=>logChain,
          setPath() { ffmpegPath = '/fake/evani-ffmpeg' }
        }
      `,
          }))
        },
      },
    ],
  })
  const spawned = []
  const fake = {
    spawn(name, args) {
      assert.equal(name, '/fake/evani-ffmpeg')
      const child = Object.assign(new EventEmitter(), {
        args,
        stdin: new EventEmitter(),
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
      })
      spawned.push(child)
      return child
    },
  }
  const m = {}
  const require = createRequire(import.meta.url)
  new Function('module', 'require', '__dirname', '__filename', b.outputFiles[0].text)(
    m,
    (name) => {
      if (name === 'electron') return { app: { getPath: () => dir, getAppPath: () => dir, getVersion: () => 'test' } }
      if (name === 'node:child_process' || name === 'child_process') return fake
      return require(name)
    },
    dir,
    path.join(dir, 'host.cjs'),
  )
  const { host, selectProject } = m.exports
  const { id } = selectProject(dir)
  host.setPath()
  const studio = host.studioOf(id)
  assert.equal(host.coverDesktop({ camera: { on: true, box: { x: 0, y: 0, w: 1, h: 1 } } }, 'screen:123'), true)
  assert.equal(host.coverDesktop({ camera: { on: false, box: { x: 0, y: 0, w: 1, h: 1 } } }, 'screen:123'), false)
  const s = fixture()
  const starts = []
  const review = (ticket) =>
    host.ask(
      studio,
      { id: ticket, kind: 'goLive', question: 'Start?' },
      async (_poll, _listing, run) => {
        starts.push(run)
      },
      s.review,
    )
  const yes = (ticket, format) => host.answer(id, ticket, true, false, undefined, format)
  review('stale')
  assert.equal((await host.verticalOptions(id, 'other')).ok, false)
  const pending = yes('stale', await s.choice())
  await host.answer(id, 'stale', false)
  assert.equal((await pending).ok, false)
  assert.equal(starts.length, 0)
  review('initial')
  studio.confirm.picker = s.picker
  studio.confirm.picked = () => {
    review('q')
    studio.confirm.view.verticalRequired = true
  }
  assert.equal((await host.verticalEvents(id, 'initial')).events[0].id, 'event')
  assert.equal((await host.verticalEvents(id, 'initial', 'not-an-id')).ok, false)
  assert.equal((await host.verticalEvents(id, 'initial', directId)).ok, false)
  assert.equal((await host.verticalPick(id, 'initial', 'event')).ok, false)
  assert.equal((await host.verticalEvents(id, 'initial')).events[0].id, 'event')
  assert.equal((await host.verticalPick(id, 'initial', 'event')).ok, true)
  assert.equal((await yes('initial')).ok, false)
  assert.equal((await yes('q')).ok, false)
  const selected = (await host.verticalOptions(id, 'q')).options[0]
  const format = { mode: 'custom', streamId: selected.id, confirmed: true, portrait }
  assert.equal((await yes('q', { ...format, confirmed: false })).ok, false)
  assert.equal((await yes('q', format)).ok, true)
  assert.equal((await yes('q', format)).ok, false)
  assert.equal(starts.length, 1)
  const vertical = starts[0]
  const session = {
    projectId: id,
    stream: null,
    stats: { dropped: 0 },
    priorities: new Map(),
    samples: [],
    sendingSince: null,
    ingest: vertical.primary.ingestUrl,
    vertical,
    enc: {
      settings: studio.saved.settings,
      video: { out: 'wide-pipe', width: 1280, height: 720 },
      output: vertical.primary.ingestUrl,
    },
    keeper: {
      progress() {},
      exited() {},
      restartingNow() {
        return false
      },
    },
  }
  const step = { id: 'cpu', label: 'CPU', encoder: 'libopenh264' }
  host.spawnEncoder(session, step)
  const proc = spawned[0]
  assert.match(proc.args.at(-1), /secret-wide.*secret-portrait/)
  proc.stdout.emit('data', 'frame=4\nprogress=continue\n')
  proc.stderr.emit('data', 'Slave muxer #')
  assert.ok(vertical.secondaryId)
  proc.stderr.emit('data', '1 failed: secret-portrait, continuing with 1/2 slaves.')
  assert.equal(vertical.secondaryId, undefined)
  assert.equal(session.stream, proc)
  proc.emit('exit', 1)
  host.spawnEncoder(session, step)
  assert.equal(spawned[1].args.at(-1), session.ingest)
  assert.ok(!spawned[1].args.includes('tee'))
  spawned[1].emit('exit', 0)
  await host.logDone()
  const logs = fs
    .readdirSync(path.join(dir, 'logs'))
    .map((name) => fs.readFileSync(path.join(dir, 'logs', name), 'utf8'))
    .join('')
  assert.doesNotMatch(logs, /secret-wide|secret-portrait/)
})
