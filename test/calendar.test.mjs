import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setImmediate as flush } from 'node:timers/promises'
import { build } from 'esbuild'

const modules = new Map([
  ['node:os', 'export const homedir=()=>__dirname'],
  [
    'node:child_process',
    `
      import { EventEmitter } from 'node:events'
      import { PassThrough } from 'node:stream'
      export const fake = { destinations: [], fail: true }
      export function spawn(_, args) {
        fake.destinations.push(args.at(-1))
        fake.onSpawn?.()
        if (fake.fail) throw Error('synthetic encoder failure')
        return fake.process = Object.assign(new EventEmitter(), {
          stdin: new PassThrough(), stderr: new PassThrough(), exitCode: 0
        })
      }
    `,
  ],
  ['./youtubeKeychain', 'export const macYouTubeStore=()=>null'],
  ['./calendarBridge', 'export const startCalendarBridge=async()=>{}'],
  [
    './youtubeConnection',
    'export function createYouTubeConnection({changed}){return {view:()=>({accountRevision:"A"}),startup:()=>{},attach:changed}}',
  ],
])
const { outputFiles } = await build({
  stdin: {
    resolveDir: resolve('preview'),
    loader: 'ts',
    contents:
      'export * from "./youtube"; export * from "./calendarDates"; export * from "./calendar"; export * from "./calendarThumbnails"; export * from "./calendarStore"; export * from "../src/shared/youtubeEventId"; export {fake} from "node:child_process"',
  },
  bundle: true,
  platform: 'node',
  write: false,
  format: 'cjs',
  plugins: [
    {
      name: 'isolate',
      setup(b) {
        b.onResolve({ filter: /.*/ }, (a) => (modules.has(a.path) ? { path: a.path, namespace: 'mock' } : undefined))
        b.onLoad({ filter: /.*/, namespace: 'mock' }, (a) => ({ contents: modules.get(a.path) }))
        b.onLoad({ filter: /\/preview\/youtube\.ts$/ }, async (a) => ({
          contents:
            (await import('node:fs')).readFileSync(a.path, 'utf8') +
            '\nexport const attach=account.attach, tick=update',
          loader: 'ts',
        }))
      },
    },
  ],
})
const fields = {
  title: 'Code on air',
  description: 'Dev diary',
  privacy: 'private',
  madeForKids: false,
  start: '2040-04-04T20:00:00+02:00',
}
const create = { action: 'create', fields, confirm: 'SCHEDULE', accountRevision: 'A' }
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'evani-calendar-services-'))
  const file = join(root, 'studio.cjs')
  const require = createRequire(import.meta.url)
  writeFileSync(file, outputFiles[0].contents)
  writeFileSync(join(root, 'ffmpeg'), '', { mode: 0o700 })
  const api = require(file)
  t.after(() => {
    api.attach()
    delete require.cache[require.resolve(file)]
    rmSync(root, { recursive: true, force: true })
  })
  const items = [],
    calls = []
  const channel = { id: 'UC_mock', title: 'Simulator' }
  const assigned = {
    id: 'studio-feed',
    cdn: { ingestionInfo: { rtmpsIngestionAddress: 'rtmps://a.youtube.com/live2', streamName: 'PRIVATE_KEY' } },
    status: { streamStatus: 'ready', healthStatus: { status: 'noData' } },
  }
  const client = {
    token: async () => 'synthetic',
    fetch: async (url, init) => {
      const u = new URL(url),
        id = u.searchParams.get('id')
      const path = u.pathname.split('/').pop()
      const method = init.method
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : null
      const status = u.searchParams.get('broadcastStatus')
      if (u.pathname.endsWith('/thumbnails/set') && method === 'POST') {
        calls.push({ method, path, videoId: u.searchParams.get('videoId'), bytes: Buffer.from(init.body) })
        return Response.json({})
      }
      calls.push({ path, method, body, id, status })
      if (path === 'channels' || path === 'videos') return Response.json({ items: [] })
      if (path === 'liveBroadcasts') {
        if (method === 'GET') {
          const matches = items.filter((item) =>
            id ? item.id === id : (status === 'active') === (item.status.lifeCycleStatus === 'live'),
          )
          return Response.json({ items: matches })
        }
        if (method === 'POST') {
          const b = {
            id: 'event-' + (items.length + 1),
            snippet: { ...body.snippet, channelId: channel.id },
            contentDetails: body.contentDetails,
            status: { lifeCycleStatus: 'created', ...body.status },
          }
          items.push(b)
          return Response.json(b)
        }
        if (method === 'PUT') {
          const b = items.find((i) => i.id === body.id)
          Object.assign(b.snippet, body.snippet)
          Object.assign(b.status, body.status)
          return Response.json(b)
        }
      }
      if (path === 'liveStreams' && method === 'GET') return Response.json({ items: [assigned] })
      if (path === 'liveStreams')
        return Response.json({
          id: 'feed123',
          cdn: { ingestionInfo: { rtmpsIngestionAddress: 'rtmps://a.youtube.com/live2', streamName: 'simulated' } },
        })
      if (path === 'bind') {
        const b = items.find((i) => i.id === id)
        b.contentDetails.boundStreamId = u.searchParams.get('streamId')
        return Response.json(b)
      }
      if (path === 'transition') {
        const b = items.find((i) => i.id === id)
        b.status.lifeCycleStatus = status
        return Response.json(b)
      }
      throw Error('unhandled fake request')
    },
  }
  api.attach(client, channel)
  const ctx = { client, channelId: channel.id, channel: channel.title, accountRevision: 'A', sending: false }
  const calendar = api.createCalendar(() => ctx)
  const dispatch = (path, data) => api.youtube(path, Buffer.from(JSON.stringify(data)))
  const folder = join(root, 'Library', 'Application Support', 'Evani Live', 'Calendar')
  return { items, calls, calendar, ctx, api, dispatch, run: calendar.run, assigned, fake: api.fake, folder }
}
test('local dates span month, year and daylight saving boundaries', (t) => {
  const old = process.env.TZ
  process.env.TZ = 'Europe/Copenhagen'
  t.after(() => {
    if (old) process.env.TZ = old
    else delete process.env.TZ
  })
  const {
    api: { monthGrid, localStart, localDay, dateKey, suggestedStart },
  } = setup(t)
  const grid = monthGrid(localDay('2028-02-13')).map(dateKey)
  assert.equal(grid[0], '2028-01-31')
  assert.equal(grid.at(-1), '2028-03-05')
  assert.ok(grid.includes('2028-02-29'))
  assert.equal(localStart('2028-03-26', '02:30'), '')
  assert.equal(localStart('2028-10-29', '02:30', '2028-10-29T01:30:00Z'), '2028-10-29T01:30:00Z')
  assert.equal(localStart('2028-02-30', '21:00'), '')
  assert.equal(dateKey(suggestedStart('2028-12-31', new Date('2028-12-31T23:59'))), '2029-01-01')
})
test('Codex and browser share persistent drafts, even while signed out', async (t) => {
  const { dispatch, ctx, run, calls } = setup(t)
  ctx.client = undefined
  ctx.channel = ''
  const { draft } = await run({ action: 'save', fields: { ...fields, madeForKids: null } })
  assert.equal(draft.start, '2040-04-04T18:00:00.000Z')
  assert.deepEqual((await dispatch('calendar', { action: 'list' })).snapshot.drafts, [draft])
  const newer = await dispatch('calendar', {
    action: 'save',
    id: draft.id,
    version: draft.version,
    fields: { ...fields, privacy: 'public' },
  })
  assert.equal((await run({ action: 'list' })).snapshot.drafts[0].version, newer.draft.version)
  assert.ok((await run({ action: 'remove', id: draft.id, version: draft.version })).error)
  assert.ok((await run(create)).error)
  assert.equal(calls.filter((c) => c.method !== 'GET').length, 0)
})
test('missing consent, invalid dates, unknown audience and stale revisions cannot create events', async (t) => {
  const { run, calls } = setup(t)
  for (const bad of [
    { madeForKids: null },
    { start: '2020-05-01T10:00Z' },
    { start: '2040-06-31T12:00Z' },
    { start: '2040-06-15T13:00' },
    { privacy: 'unknown' },
    { title: ' ' },
    { description: '🌎'.repeat(1400) },
  ])
    assert.ok((await run({ ...create, fields: { ...fields, ...bad } })).error)
  for (const patch of [
    { confirm: undefined },
    { accountRevision: 'wrong' },
    { action: 'delete' },
    { id: 'missing' },
    { extras: { thumbnail: 'file:///secret', tags: '', categoryId: '' } },
    { extras: { thumbnail: '', tags: '', categoryId: '', latency: 'unsupported' } },
  ])
    assert.ok((await run({ ...create, ...patch })).error)
  assert.equal(calls.length, 0)
})
test('Review keeps the selected output latency for a new private event', async (t) => {
  const { run } = setup(t)
  const { event } = await run({
    ...create, fields: { ...fields, privacy: 'private' },
    extras: { tags: '', categoryId: '', thumbnail: '', latency: 'ultraLow' },
  })
  assert.equal(event.privacy, 'private')
  assert.equal(event.latency, 'ultraLow')
  assert.equal(event.dvr, true)
})
test('a saved draft becomes one unbound DVR event and reschedules under the same ID', async (t) => {
  const { run, calendar, calls, items } = setup(t)
  const { draft } = await run({ action: 'save', fields })
  const { event } = await run({ ...create, id: draft.id, version: draft.version })
  assert.equal(event.watchUrl, 'https://www.youtube.com/watch?v=event-1')
  assert.equal(event.latency, 'low')
  assert.equal(event.dvr, true)
  assert.equal(event.autoStop, false)
  assert.equal(items[0].contentDetails.enableAutoStop, false)
  assert.equal(event.canUse, true)
  assert.equal(items[0].contentDetails.boundStreamId, undefined)
  assert.equal((await run({ action: 'list' })).snapshot.drafts.length, 0)
  assert.ok((await run(create)).error)
  const update = {
    ...create,
    action: 'update',
    version: event.version,
    id: event.id,
    fields: { ...fields, start: '2040-04-04T22:00:00+02:00', privacy: 'unlisted' },
  }
  const result = await run(update)
  assert.equal(result.event.id, event.id)
  assert.equal(result.event.start, '2040-04-04T20:00:00.000Z')
  assert.equal(result.event.autoStop, false)
  assert.ok((await run(update)).error)
  await assert.rejects(calendar.forStart(event, 'private', false))
  assert.equal((await calendar.forStart(result.event, 'unlisted', false)).id, event.id)
  await assert.rejects(calendar.forStart(result.event, 'public', false))
  assert.deepEqual(
    calls.filter((c) => c.method !== 'GET').map((c) => c.method + ' ' + c.path),
    ['POST liveBroadcasts', 'PUT liveBroadcasts'],
  )
})
const thumbnail =
  'data:image/jpeg;base64,/9j/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABAAEBAREA/8QAJgABAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQAAPwA//9k='
const jpeg = Buffer.from(thumbnail.split(',')[1], 'base64')

test('Producer artwork persists across local draft edits and travels to review without studio extras', async (t) => {
  const { api, run, calls } = setup(t)
  const { draft } = await run({ action: 'save', fields, thumbnail })
  assert.equal(draft.hasThumbnail, true)
  const read = ({ id, version }) => run({ action: 'draftThumbnail', id, version })
  const { snapshot } = await run({ action: 'list' })
  assert.deepEqual(snapshot.drafts, [draft])
  assert.equal(JSON.stringify(snapshot).includes('base64'), false)
  assert.deepEqual(await read(draft), { thumbnail })
  const target = api.thumbnailTargets(snapshot, false)[0]
  const replacement = api.thumbnailChange(snapshot, false, target, thumbnail)
  const { draft: next } = await run(replacement)
  assert.equal(next.id, draft.id)
  assert.notEqual(next.version, draft.version)
  assert.ok((await read(draft)).error)
  assert.ok((await run(replacement)).error)
  const { draft: edited } = await run({ action: 'save', fields, id: next.id, version: next.version })
  assert.deepEqual(await read(edited), { thumbnail })
  assert.equal(
    calls.some((c) => c.method !== 'GET'),
    false,
  )
  const studio = { thumbnail: 'other', tags: 'foo', categoryId: '20' }
  const extras = api.scheduleExtras(studio, false, thumbnail)
  assert.deepEqual(extras, { thumbnail, tags: '', categoryId: '' })
  assert.deepEqual(api.scheduleExtras(studio, true, thumbnail), { ...studio, thumbnail })
  assert.deepEqual(api.scheduleExtras(studio, true), studio)
  assert.equal(api.scheduleExtras(studio, false), undefined)
  const { event, warning } = await run({ ...create, id: edited.id, version: edited.version, extras })
  assert.equal(warning, undefined)
  assert.deepEqual(
    calls.filter((c) => c.path === 'set'),
    [{ method: 'POST', path: 'set', videoId: event.id, bytes: jpeg }],
  )
  assert.ok((await read(edited)).error)
})

test('CLI scheduling uses the selected draft JPEG without returning its bytes over the socket', async (t) => {
  const { run, calendar, calls, folder } = setup(t)
  const { draft } = await run({ action: 'save', fields, thumbnail })
  const ref = { id: draft.id, version: draft.version }
  assert.ok((await calendar.bridge({ action: 'draftThumbnail', ...ref })).error)
  const list = await calendar.bridge({ action: 'list' })
  assert.equal(list.snapshot.drafts[0].hasThumbnail, true)
  const result = await calendar.bridge({ ...create, ...ref })
  assert.equal(result.warning, undefined)
  assert.doesNotMatch(JSON.stringify([list, result]), /base64/)
  assert.deepEqual(
    calls.filter((c) => c.path === 'set'),
    [{ method: 'POST', path: 'set', videoId: result.event.id, bytes: jpeg }],
  )
  assert.deepEqual(readdirSync(folder), ['drafts.json'])
})

test('a different or damaged saved JPEG blocks scheduling before inserting a YouTube event', async (t) => {
  const { run, calendar, calls, folder } = setup(t)
  const { draft } = await run({ action: 'save', fields, thumbnail })
  const ref = { id: draft.id, version: draft.version }
  const modified = Buffer.from(jpeg)
  modified[8] = 2
  const extras = { tags: '', categoryId: '', thumbnail: 'data:image/jpeg;base64,' + modified.toString('base64') }
  assert.match((await run({ ...create, ...ref, extras })).error, /thumbnail changed/)
  writeFileSync(join(folder, draft.id + '-' + draft.version + '.jpg'), jpeg.subarray(0, 5))
  assert.match((await calendar.bridge({ ...create, ...ref })).error, /valid JPEG/)
  assert.equal(calls.length, 0)
  assert.deepEqual((await run({ action: 'list' })).snapshot.drafts, [draft])
})

for (const source of ['studio', 'CLI']) {
  test(source + ' retains an approved JPEG when an event exists but its thumbnail upload fails', async (t) => {
    const { run, calendar, items, ctx, folder } = setup(t)
    const { draft } = await run({ action: 'save', fields, thumbnail })
    const request = { ...create, id: draft.id, version: draft.version }
    if (source === 'studio') request.extras = { tags: '', categoryId: '', thumbnail }
    const submit = source === 'studio' ? run : calendar.bridge
    const send = ctx.client.fetch
    let attempts = 0
    ctx.client.fetch = async (url, init) => {
      if (new URL(url).pathname.endsWith('/thumbnails/set')) {
        attempts++
        throw Error('DO_NOT_DISPLAY')
      }
      return send(url, init)
    }
    const result = await submit(request)
    assert.equal(result.event.watchUrl, 'https://www.youtube.com/watch?v=event-1')
    assert.match(result.warning, /YouTube event already exists/)
    assert.doesNotMatch(JSON.stringify(result), /DO_NOT_DISPLAY|base64/)
    const name = readdirSync(folder).find((name) => name.endsWith('.jpg'))
    assert.ok(name.startsWith('thumbnail-event-1-'))
    assert.ok(result.warning.includes(name))
    assert.deepEqual(readFileSync(join(folder, name)), jpeg)
    if (process.getuid) assert.equal(statSync(join(folder, name)).mode & 0o777, 0o600)
    assert.deepEqual((await run({ action: 'list' })).snapshot.drafts, [])
    assert.ok((await submit(request)).error)
    assert.equal(attempts, 1)
    assert.equal(items.length, 1)
  })
}

test('if recovery storage fails, keep the draft image and warn against rescheduling', async (t) => {
  const { api, run, ctx, items } = setup(t)
  const { draft } = await run({ action: 'save', fields, thumbnail })
  const store = api.createCalendarStore()
  store.recoverThumbnail = () => {
    throw Error('no space')
  }
  const calendar = api.createCalendar(() => ctx, store)
  const send = ctx.client.fetch
  ctx.client.fetch = (url, init) =>
    new URL(url).pathname.endsWith('/thumbnails/set') ? Promise.reject(Error()) : send(url, init)
  const ref = { id: draft.id, version: draft.version }
  const result = await calendar.run({ ...create, ...ref })
  assert.match(result.warning, /Do not schedule it again/)
  assert.deepEqual(await run({ action: 'draftThumbnail', ...ref }), { thumbnail })
  assert.ok((await calendar.run({ ...create, ...ref })).error)
  assert.equal(items.length, 1)
})

test('Producer selects drafts and scheduled streams in date order and updates only the reviewed thumbnail', async (t) => {
  const { api, run, calls, items } = setup(t)
  const { event } = await run(create)
  const { draft } = await run({ action: 'save', fields: { ...fields, start: '2040-04-04T20:01:00+02:00' } })
  const { snapshot } = await run({ action: 'list' })
  snapshot.shorts = [{ ...event, status: 'scheduled' }]
  snapshot.instant = [{ ...event, instant: true }]
  const targets = api.thumbnailTargets(snapshot, true)
  assert.deepEqual(
    targets.map((t) => [t.id, t.kind]),
    [
      [event.id, 'youtube'],
      [draft.id, 'draft'],
    ],
  )
  assert.deepEqual(api.thumbnailTargets(snapshot, false), [targets[1]])
  const [target] = targets
  assert.throws(() => api.thumbnailChange({ ...snapshot, accountRevision: 'B' }, true, target, thumbnail))
  const change = api.thumbnailChange(snapshot, true, target, thumbnail)
  const before = structuredClone(items)
  calls.length = 0
  assert.deepEqual(await run(change), { event })
  assert.deepEqual(
    calls.map((c) => c.method + ' ' + c.path),
    ['GET liveBroadcasts', 'POST set'],
  )
  assert.equal(calls[1].videoId, event.id)
  assert.deepEqual(calls[1].bytes, jpeg)
  assert.deepEqual(items, before)
})

test('thumbnail changes reject stale, invalid, unreviewed and on-air targets, even during token refresh', async (t) => {
  const { run, ctx, items, calls } = setup(t)
  const { event } = await run(create)
  const change = {
    action: 'thumbnail',
    id: event.id,
    version: event.version,
    thumbnail,
    accountRevision: 'A',
    confirm: 'THUMBNAIL',
  }
  calls.length = 0
  for (const patch of [
    { confirm: 'SCHEDULE' },
    { accountRevision: 'B' },
    { thumbnail: 'file:///other' },
    { thumbnail: thumbnail.slice(0, -12) },
    { version: 'stale' },
    { id: undefined },
    { version: undefined },
  ])
    assert.ok((await run({ ...change, ...patch })).error)
  ctx.sending = true
  assert.ok((await run(change)).error)
  ctx.sending = false
  items[0].status.lifeCycleStatus = 'live'
  assert.ok((await run(change)).error)
  items[0].status.lifeCycleStatus = 'ready'
  items[0].snippet.title += '!'
  assert.ok((await run(change)).error)
  items[0].snippet.title = fields.title
  let tokens = 0
  ctx.client.token = async () => {
    if (++tokens === 2) ctx.accountRevision = 'B'
    return 'synthetic'
  }
  assert.ok((await run(change)).error)
  assert.equal(tokens, 2)
  assert.equal(
    calls.some((c) => c.method !== 'GET'),
    false,
  )
})

test('a lost thumbnail response never triggers a second upload or rewrites the listing', async (t) => {
  const { run, ctx, calls } = setup(t)
  const { event } = await run(create)
  calls.length = 0
  const send = ctx.client.fetch
  let attempts = 0
  ctx.client.fetch = async (url, init) => {
    if (new URL(url).pathname.endsWith('/thumbnails/set')) {
      attempts++
      throw Error('DO_NOT_DISPLAY')
    }
    return send(url, init)
  }
  const result = await run({
    action: 'thumbnail',
    id: event.id,
    version: event.version,
    thumbnail,
    confirm: 'THUMBNAIL',
    accountRevision: 'A',
  })
  assert.match(result.error, /Check YouTube Studio/)
  assert.doesNotMatch(result.error, /DO_NOT_DISPLAY/)
  assert.equal(attempts, 1)
  assert.equal(
    calls.some((c) => c.method !== 'GET'),
    false,
  )
})

test('a lost response never triggers a retry or exposes secrets', async (t) => {
  const { run, ctx, calls } = setup(t)
  let count = 0
  const fetch = ctx.client.fetch
  ctx.client.fetch = async (url, init) => {
    if (init.method === 'POST') {
      count++
      throw Error('SECRET')
    }
    return fetch(url, init)
  }
  const [a, b] = await Promise.all([run(create), run(create)])
  assert.match(a.error, /check YouTube Studio/)
  assert.match(b.error, /saving/)
  assert.doesNotMatch(JSON.stringify(a), /SECRET/)
  assert.ok((await run(create)).error)
  assert.equal(count, 1)
  assert.equal(
    calls.every((c) => c.method === 'GET'),
    true,
  )
})
test('a credential change mid-read, an ineligible event or different channel cannot be used', async (t) => {
  const { calendar, run, items, ctx } = setup(t)
  const { event } = await run(create)
  items[0].contentDetails.boundStreamId = 'other'
  assert.equal((await run({ action: 'list' })).snapshot.events[0].canUse, true)
  await assert.rejects(calendar.forStart(event, 'private', false))
  items[0].contentDetails.enableAutoStart = false
  assert.equal((await run({ action: 'list' })).snapshot.events[0].canUse, false)
  await assert.rejects(calendar.forStart(event, 'private', false))
  items[0].snippet.channelId = 'another'
  assert.deepEqual((await run({ action: 'list' })).snapshot.events, [])
  const pending = run({ action: 'list' })
  ctx.accountRevision = 'B'
  assert.ok((await pending).error)
})
test('manual scheduled start binds only its existing event and preserves it if the encoder fails', async (t) => {
  const { dispatch, calls, items } = setup(t)
  const { event } = await dispatch('calendar', create)
  const start = {
    ...fields,
    confirm: 'GO LIVE',
    accountRevision: 'A',
    scheduled: { id: event.id, version: event.version },
    thumbnail: 'ignore',
    tags: 'Test',
  }
  await assert.rejects(dispatch('start', { ...start, scheduled: { id: event.id, version: 'stale' } }))
  assert.equal(
    calls.some((c) => c.path === 'bind'),
    false,
  )
  await assert.rejects(dispatch('start', start))
  assert.equal(items.length, 1)
  assert.equal(items[0].contentDetails.boundStreamId, null)
  assert.deepEqual(
    calls.filter((c) => c.method !== 'GET').map((c) => c.path),
    ['liveBroadcasts', 'liveStreams', 'bind', 'bind'],
  )
  assert.equal((await dispatch('state', {})).phase, '')
})

async function reviewed(t, instant = false) {
  const fixture = setup(t)
  const { dispatch, calls, items, assigned } = fixture
  await dispatch('calendar', create)
  const item = items[0]
  item.contentDetails.boundStreamId = assigned.id
  item.status.lifeCycleStatus = 'ready'
  if (instant) delete item.snippet.scheduledStartTime
  const { snapshot } = await dispatch('calendar', { action: 'list' })
  const event = instant ? snapshot.instant[0] : snapshot.events[0]
  assert.equal(event.canUse, true)
  assert.equal(event.bound, true)
  assert.doesNotMatch(JSON.stringify(snapshot), /studio-feed|PRIVATE_KEY|rtmps:/)
  const start = {
    ...fields,
    confirm: 'GO LIVE',
    accountRevision: 'A',
    scheduled: { id: event.id, version: event.version },
    useAssignedStream: true,
  }
  calls.length = 0
  return { ...fixture, item, start, event }
}

const studioId = 'Studio-ID_1'
const discover = { action: 'findEvents', accountRevision: 'A' }
const lookup = { action: 'findEvent', accountRevision: 'A', id: studioId }

test('only a specific YouTube watch, live, short or Studio address yields one video ID', (t) => {
  const { youtubeEventId } = setup(t).api
  for (const raw of [
    '  ' + studioId + '\n',
    'https://studio.youtube.com/video/' + studioId + '/livestreaming?c=abc',
    'https://studio.youtube.com/video/' + studioId + '/edit',
    'https://www.youtube.com/watch?list=q&v=' + studioId + '&t=54',
    'https://m.youtube.com/watch?v=' + studioId,
    'youtube.com/live/' + studioId + '?feature=share',
    'https://youtu.be/' + studioId + '?si=abc',
  ])
    assert.equal(youtubeEventId(raw), studioId)
  for (const raw of [
    undefined,
    '',
    'not-a-video-id',
    studioId + ',',
    'rtmps://example.com/live2/' + studioId,
    'https://studio.youtube.com/channel/' + studioId + '/livestreaming',
    'https://studio.youtube.com.evil.example/video/' + studioId + '/livestreaming',
    'https://evil.example@www.youtube.com/watch?v=' + studioId,
    'https://www.youtube.com/watch?v=' + studioId + '&v=' + studioId,
    'https://youtu.be/' + studioId + '/other',
    'https://youtu.be/' + studioId + '?v=SomeOtherID',
    'https://www.youtube.com/watch?v=' + studioId + '&q=' + 'x'.repeat(2048),
  ])
    assert.equal(youtubeEventId(raw), undefined)
})

async function discoveryFixture(t) {
  const fixture = await reviewed(t, true)
  const { ctx, item } = fixture
  item.id = studioId
  const me = { id: ctx.channelId }
  const fetch = ctx.client.fetch
  const requests = []
  ctx.client.fetch = async (url, init) => {
    const u = new URL(url)
    requests.push([init.method, u.pathname.split('/').pop(), u.searchParams.get('mine')])
    if (u.pathname.endsWith('/channels')) return Response.json({ items: [me] })
    return fetch(url, init)
  }
  return { ...fixture, requests, me }
}

test('Find stream verifies channel, returns private and incomplete waiting rows and skips drafts and Shorts', async (t) => {
  const { run, items, item, requests, calendar, dispatch } = await discoveryFixture(t)
  await run({ action: 'save', fields })
  const revision = calendar.revision()
  items.push({
    ...item,
    id: 'Other-ID_12',
    snippet: { ...item.snippet, scheduledStartTime: fields.start },
    contentDetails: { enableAutoStart: false },
    status: { ...item.status, lifeCycleStatus: 'created' },
  })
  const { snapshot } = await run(discover)
  assert.deepEqual(requests, [
    ['GET', 'channels', 'true'],
    ['GET', 'liveBroadcasts', null],
  ])
  assert.deepEqual(snapshot.drafts, [])
  assert.equal(snapshot.shorts, undefined)
  assert.equal(snapshot.events[0].canUse, false)
  assert.equal(snapshot.instant[0].canUse, true)
  assert.equal(snapshot.instant[0].privacy, 'private')
  const { event } = await dispatch('calendar', lookup)
  assert.notEqual(event.version, snapshot.instant[0].version)
  assert.deepEqual(event, { ...snapshot.instant[0], version: event.version })
  assert.doesNotMatch(JSON.stringify(event), /studio-feed|PRIVATE_KEY|rtmps:/)
  assert.equal(calendar.revision(), revision)
  item.contentDetails.enableAutoStart = false
  const refreshed = (await run(lookup)).event
  assert.equal(refreshed.canUse, false)
  assert.notEqual(refreshed.version, event.version)
  await assert.rejects(calendar.forStart(event, 'private', false, true))
  assert.ok(requests.every(([method]) => method === 'GET'))
})

test('Find stream rejects malformed IDs, account changes, foreign events and stale sessions', async (t) => {
  const { run, requests, me, ctx, item } = await discoveryFixture(t)
  for (const id of [null, '', 'abc', 'https://youtu.be/' + studioId, [studioId], studioId + ',' + studioId])
    assert.match((await run({ ...lookup, id })).error, /video ID/)
  assert.match((await run({ ...discover, accountRevision: 'old' })).error, /changed/)
  ctx.pending = true
  assert.match((await run(lookup)).error, /changed/)
  ctx.pending = false
  const client = ctx.client
  ctx.client = undefined
  assert.match((await run(discover)).error, /Connect/)
  assert.deepEqual(requests, [])
  ctx.client = client
  me.id = 'foreign'
  assert.match((await run(discover)).error, /reconnect/)
  assert.equal(requests.length, 1)
  me.id = ctx.channelId
  item.snippet.channelId = 'foreign'
  assert.match((await run(lookup)).error, /connected YouTube channel/)
  assert.match((await run(discover)).error, /channel/)
  item.snippet.channelId = me.id
  const fetch = client.fetch
  client.fetch = async (url, init) => {
    const r = await fetch(url, init)
    if (url.includes('liveBroadcasts')) ctx.accountRevision = 'new'
    return r
  }
  assert.match((await run(lookup)).error, /changed/)
})

test('direct lookup explains non-waiting states and missing events without leaking API errors', async (t) => {
  const { run, item, ctx, items } = await discoveryFixture(t)
  for (const [status, reason] of [
    ['live', /live/],
    ['liveStarting', /starting/],
    ['testing', /testing/],
    ['testStarting', /testing/],
    ['complete', /ended/],
    ['revoked', /removed/],
    ['unknown', /status/],
  ]) {
    item.status.lifeCycleStatus = status
    assert.match((await run(lookup)).error, reason)
  }
  items.length = 0
  assert.match((await run(lookup)).error, /couldn’t find/)
  assert.deepEqual((await run(discover)).snapshot.events, [])
  for (const status of [401, 403, 404, 500]) {
    ctx.client.fetch = async () => Response.json({ error: { message: 'SECRET' } }, { status })
    const result = await run(lookup)
    assert.ok(result.error)
    assert.doesNotMatch(result.error, /SECRET/)
  }
})

test('Stream now events stay off the calendar, cannot be edited and require a configured encoder', async (t) => {
  const { item, event, items, run, calls, calendar } = await reviewed(t, true)
  assert.equal(event.instant, true)
  assert.equal(event.start, '')
  items.push({
    ...item,
    id: 'epoch',
    snippet: { ...item.snippet, scheduledStartTime: '1970-01-01T00:00:00Z' },
    contentDetails: { enableAutoStart: true },
  })
  const { snapshot } = await run({ action: 'list' })
  assert.deepEqual(snapshot.events, [])
  assert.equal(snapshot.instant.length, 2)
  const unbound = snapshot.instant.find((e) => e.id === 'epoch')
  assert.equal(unbound.canUse, false)
  await assert.rejects(calendar.forStart(unbound, 'private', false))
  assert.match((await run({ ...create, action: 'update', id: event.id, version: event.version })).error, /Stream now/)
  delete item.status.selfDeclaredMadeForKids
  delete item.status.madeForKids
  assert.equal((await run({ action: 'list' })).snapshot.instant.find((e) => e.id === event.id).canUse, false)
  assert.ok(calls.every((c) => c.method === 'GET'))
})

test('assigned encoder requires specific consent and does not fall back if removed or replaced', async (t) => {
  const { start, dispatch, calls, item, fake } = await reviewed(t)
  for (const useAssignedStream of [undefined, false, 'true', 1])
    await assert.rejects(dispatch('start', { ...start, useAssignedStream }))
  await assert.rejects(dispatch('start', { ...start, scheduled: undefined }))
  item.contentDetails.boundStreamId = 'replacement'
  await assert.rejects(dispatch('start', start))
  delete item.contentDetails.boundStreamId
  await assert.rejects(dispatch('start', start))
  const { snapshot } = await dispatch('calendar', { action: 'list' })
  await assert.rejects(dispatch('start', { ...start, scheduled: snapshot.events[0] }))
  assert.ok(calls.every((c) => c.path === 'liveBroadcasts' && c.method === 'GET'))
  assert.deepEqual(fake.destinations, [])
})

test('a different, busy or malformed stream and any shared live or future key prevent encoder startup', async (t) => {
  const { start, dispatch, assigned, calls, items, item, fake } = await reviewed(t)
  const original = structuredClone(assigned)
  for (const override of [
    { id: 'wrong' },
    { cdn: {} },
    { status: {} },
    { status: { streamStatus: 'active' } },
    { status: { streamStatus: 'created' } },
    ...['good', 'ok', 'bad', 'unknown'].map((status) => ({
      status: { streamStatus: 'ready', healthStatus: { status } },
    })),
  ]) {
    Object.assign(assigned, original, override)
    await assert.rejects(dispatch('start', start))
  }
  Object.assign(assigned, original)
  for (const lifeCycleStatus of ['created', 'live']) {
    items.push({ ...item, id: 'conflict', status: { ...item.status, lifeCycleStatus } })
    await assert.rejects(dispatch('start', start))
    assert.match((await dispatch('state', {})).error, /own stream key/)
    items.pop()
  }
  assert.ok(calls.some((c) => c.status === 'active'))
  assert.ok(calls.some((c) => c.status === 'upcoming'))
  assert.ok(calls.every((c) => c.method === 'GET'))
  assert.deepEqual(fake.destinations, [])
})

test('an encoder or event that changes during preflight is rechecked before sending', async (t) => {
  const { start, dispatch, ctx, assigned, item, calls, fake } = await reviewed(t, true)
  const fetch = ctx.client.fetch
  for (const change of [
    () => {
      assigned.status.streamStatus = 'active'
    },
    () => {
      assigned.cdn.ingestionInfo.streamName = 'CHANGED'
    },
    () => {
      item.status.lifeCycleStatus = 'live'
    },
  ]) {
    assigned.status.streamStatus = 'ready'
    assigned.cdn.ingestionInfo.streamName = 'PRIVATE_KEY'
    ctx.client.fetch = async (url, init) => {
      const response = await fetch(url, init)
      if (new URL(url).searchParams.get('broadcastStatus') === 'active') change()
      return response
    }
    await assert.rejects(dispatch('start', start))
  }
  assert.ok(calls.every((c) => c.method === 'GET'))
  assert.deepEqual(fake.destinations, [])
})

test('an assigned stream stays bound and a competing live event is never ended after encoder failure', async (t) => {
  const { dispatch, calls, item, start, fake, api } = await reviewed(t)
  fake.onSpawn = () => {
    item.status.lifeCycleStatus = 'live'
  }
  await assert.rejects(dispatch('start', start))
  assert.equal(fake.destinations.length, 1)
  assert.equal((await dispatch('state', {})).phase, '')
  item.status.lifeCycleStatus = 'ready'
  fake.fail = false
  const { id } = await dispatch('start', start)
  await api.tick()
  await flush()
  assert.notEqual((await dispatch('state', {})).phase, 'Live')
  await dispatch('stop', { id })
  assert.equal(item.contentDetails.boundStreamId, 'studio-feed')
  assert.equal(item.status.lifeCycleStatus, 'live')
  assert.ok(calls.every((c) => c.method === 'GET'))
})

test('Stream now uses only the reviewed encoder, tracks its health and never caches its key', async (t) => {
  const { dispatch, calls, assigned, item, start, fake, api } = await reviewed(t, true)
  fake.fail = false
  assigned.status = { streamStatus: 'inactive' }
  const session = await dispatch('start', start)
  assert.deepEqual(fake.destinations, ['rtmps://a.youtube.com/live2/PRIVATE_KEY'])
  assert.equal(calls.filter((c) => c.path === 'liveStreams' && c.id === assigned.id).length, 2)
  item.status.lifeCycleStatus = 'live'
  assigned.status = { streamStatus: 'active', healthStatus: { status: 'good' } }
  fake.process.stderr.write('frame=30\ntotal_size=5000\nprogress=continue\n')
  await api.tick()
  await flush()
  await api.tick()
  await flush()
  const state = await dispatch('state', {})
  assert.equal(state.phase, 'Live')
  assert.equal(state.health, 'good')
  assert.equal(calls.filter((c) => c.path === 'liveStreams' && c.id === assigned.id).length, 3)
  assert.doesNotMatch(JSON.stringify({ state, session }), /studio-feed|PRIVATE_KEY|rtmps:/)
  assert.ok(calls.every((c) => c.method === 'GET'))
  await dispatch('stop', { id: session.id })
  assert.equal(item.status.lifeCycleStatus, 'complete')
  assert.deepEqual(
    calls.filter((c) => c.method !== 'GET').map((c) => c.path),
    ['transition'],
  )
  const next = await dispatch('start', { ...fields, confirm: 'GO LIVE', accountRevision: 'A' })
  assert.equal(fake.destinations[1], 'rtmps://a.youtube.com/live2/simulated')
  await dispatch('stop', { id: next.id })
})
