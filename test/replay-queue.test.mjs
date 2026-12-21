import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const bundle = fs.mkdtempSync(join(tmpdir(), 'evani-replay-module-'))
const outfile = join(bundle, 'queue.cjs')
await build({ entryPoints: ['preview/replayQueue.ts'], bundle: true, platform: 'node', outfile })
const { createReplayQueue } = createRequire(import.meta.url)(outfile)
fs.rmSync(bundle, { recursive: true, force: true })

const videoId = 'Xy_-1234567'
const channelId = 'UC_fixture'
const title = 'The final hours 🎮'
const minute = 60_000
const day = 1440 * minute
const key = (id) => createHash('sha256').update(id).digest('hex')
const list = { action: 'list' }
const get = { action: 'get', videoId }
const retry = { action: 'retry', videoId }
const add = { action: 'import', videoId }
const importAll = { action: 'importAll' }
const publishedAt = '2029-01-02T03:04:05Z'
const actualStartTime = '2029-04-03T08:20:30Z'
const actualEndTime = '2029-04-03T09:30:45Z'
function completed(id, snippet = {}) {
  return {
    id,
    snippet: { channelId, title: 'Stream ' + id, publishedAt, description: 'DO_NOT_STORE', ...snippet },
    status: { lifeCycleStatus: 'complete' },
  }
}
const vtt = [
  'WEBVTT',
  '00:01:02.500 --> 00:01:07.500\nHow did we fix this bug in Astra 6.3?',
  '00:01:07.500 --> 00:01:12.500\nThe truck was stuck behind the barricade.',
  '00:01:12.500 --> 00:01:17.500\nWe tried moving the scout up the hill.',
  '00:01:17.500 --> 00:01:22.500\nThat gave the convoy a clear path through.',
  '00:01:22.500 --> 00:01:27.500\nIt worked! We reached the other side.',
].join('\n\n')

// Exercise the actual captions reader and idea generator. Every HTTP response,
// the clock, the connected account and the local storage are test fixtures.
function fixture(t) {
  const offline = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('Unexpected non-fixture request')
  })
  t.after(() => assert.equal(offline.mock.callCount(), 0))
  const temp = fs.mkdtempSync(join(tmpdir(), 'evani-replays-'))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'Replays')
  const dir = join(root, key(channelId))
  const index = join(dir, 'index.json')
  const doc = join(dir, key(videoId) + '.json')
  const calls = []
  let now = Date.UTC(2031, 0, 1)
  t.mock.method(Date, 'now', () => now)
  const advance = (n) => (now += n)
  const api = { mode: 'ready', owner: channelId, gate: null, pages: [] }
  const client = {
    token: async () => 'DO_NOT_STORE',
    async fetch(input, init) {
      const url = new URL(input)
      const route = url.pathname.split('/v3/')[1]
      const id = url.searchParams.get('id') || url.searchParams.get('videoId')
      calls.push({ route, id, method: init?.method ?? 'GET', query: Object.fromEntries(url.searchParams) })
      if (api.gate) await api.gate(route)
      if (route === 'liveBroadcasts') {
        if (!id) {
          const page = api.pages.shift()
          if (!page) throw Error('Unexpected fixture history page')
          return page instanceof Response ? page : Response.json(page)
        }
        if (api.mode === 'throw') throw Error('DO_NOT_STORE')
        const event = {
          id,
          snippet: { channelId: api.owner, title, description: 'DO_NOT_STORE' },
          status: { lifeCycleStatus: 'complete' },
        }
        return Response.json({ items: [event] })
      }
      if (route === 'captions') {
        if (api.mode === 'permission' || api.mode === 'quota') {
          const reason = api.mode === 'quota' ? 'quotaExceeded' : 'forbidden'
          return Response.json({ error: { errors: [{ reason }], message: 'DO_NOT_STORE' } }, { status: 403 })
        }
        const snippet = { videoId: id, language: 'en', status: 'serving' }
        return Response.json({ items: api.mode === 'processing' ? [] : [{ id: 'track', snippet }] })
      }
      if (route === 'captions/track') return new Response(vtt)
      throw Error('Unexpected fixture request')
    },
  }
  const ctx = { channelId, client, busy: false, allowed: true }
  const open = () => createReplayQueue(() => ctx, root)
  const checks = () => calls.filter((c) => c.route === 'liveBroadcasts').length
  return { root, dir, index, doc, api, ctx, advance, calls, checks, open, q: open() }
}

test('live confirmation is durable and duplicate-safe, then one offline check stores captions and Shorts ideas', async (t) => {
  const { root, dir, index, doc, ctx, q, open, calls } = fixture(t)
  ctx.busy = true
  q.note(videoId, 'Draft title')
  q.note(videoId, 'Duplicate')
  const { items } = await q.run(list)
  assert.deepEqual(items, [
    { videoId, title: 'Draft title', createdAt: Date.now(), nextCheckAt: Date.now(), status: 'processing' },
  ])
  await q.tick()
  assert.match((await q.run(retry)).error, /after the stream/)
  assert.equal(calls.length, 0)

  const restarted = open()
  ctx.busy = false
  await restarted.tick()
  assert.deepEqual(
    calls.map((c) => c.route),
    ['liveBroadcasts', 'captions', 'captions/track'],
  )
  assert(calls.every((c) => c.method === 'GET'))
  const { item } = await open().run(get)
  assert.equal(item.status, 'ready')
  assert.equal(item.title, title)
  assert.equal(item.nextCheckAt, null)
  assert.equal(item.cues.length, 5)
  assert.deepEqual(item.cues[0], { start: 62.5, end: 67.5, text: 'How did we fix this bug in Astra 6.3?' })
  assert.equal(item.ideas.length, 1)
  assert.equal(item.ideas[0].start, 62.5)
  assert.equal(item.ideas[0].end, 87.5)
  assert.equal(item.ideas[0].title, item.cues[0].text)
  assert.equal(item.ideas[0].text, item.cues.map((c) => c.text).join(' '))
  restarted.note(videoId, 'Repeated after reconnect')
  assert.deepEqual(await restarted.run(add), { item })
  assert.deepEqual(await restarted.run(retry), { item })
  await open().tick()
  assert.equal(calls.length, 3)
  assert.doesNotMatch(JSON.stringify(await restarted.run(list)), /DO_NOT_STORE|cues|ideas|attempts/)
  assert.deepEqual(fs.readdirSync(dir).sort(), [key(videoId) + '.json', 'index.json'])
  for (const path of [index, doc]) assert.doesNotMatch(fs.readFileSync(path, 'utf8'), /DO_NOT_STORE|Bearer|token/)
  if (process.getuid) {
    for (const path of [root, dir]) assert.equal(fs.statSync(path).mode & 0o777, 0o700)
    for (const path of [index, doc]) assert.equal(fs.statSync(path).mode & 0o777, 0o600)
  }
})

test('missing permission preserves the job, then granting access resumes it, including after a restart', async (t) => {
  const { ctx, q, open, api, advance, checks } = fixture(t)
  ctx.allowed = false
  q.note(videoId, title)
  assert.equal((await q.run(get)).item.status, 'permission')
  assert.match((await q.run(retry)).error, /caption access/)
  await q.tick()
  assert.equal(checks(), 0)
  ctx.allowed = true
  api.mode = 'permission'
  await open().tick()
  assert.equal((await q.run(get)).item.status, 'permission')
  advance(day)
  await open().tick()
  assert.equal(checks(), 1)
  api.mode = 'ready'
  assert.equal((await open().run(retry)).item.status, 'ready')
  ctx.allowed = false
  assert.equal((await q.run(get)).item.cues.length, 5)
  assert.equal(checks(), 2)
})

test('only imported replays owned by the connected channel can enter its queue', async (t) => {
  const { ctx, q, api, advance, calls, open } = fixture(t)
  for (const request of [
    null,
    {},
    { action: 'bad', videoId },
    { ...add, videoId: 'short' },
    { ...add, videoId: '../../index' },
    retry,
    get,
  ])
    assert((await q.run(request)).error)
  assert.equal(calls.length, 0)
  api.owner = channelId.toLowerCase()
  assert.match((await q.run(add)).error, /connected channel/)
  assert.deepEqual(await q.run(list), { items: [] })
  assert.deepEqual(
    calls.map((c) => c.route),
    ['liveBroadcasts'],
  )
  api.owner = channelId
  advance(minute)
  api.mode = 'processing'
  assert.equal((await q.run(add)).item.status, 'processing')
  api.mode = 'ready'
  advance(minute)
  assert.equal((await open().run(retry)).item.status, 'ready')
  const saved = await q.run(get)
  ctx.channelId = channelId.toLowerCase()
  assert.deepEqual(await q.run({ ...list, channelId }), { items: [] })
  assert((await q.run(get)).error)
  assert((await q.run(retry)).error)
  ctx.channelId = channelId
  assert.deepEqual(await q.run(get), saved)
  ctx.client = undefined
  assert((await q.run(list)).error)
  assert((await q.run(get)).error)
})

test('importing channel history follows all pages, deduplicates IDs and leaves captions for the offline queue', async (t) => {
  const { q, api, index, open, calls, advance } = fixture(t)
  const first = completed(videoId, { actualStartTime, actualEndTime, title })
  const second = completed('history0002', { actualEndTime })
  const third = completed('history0003')
  const pages = [
    { items: [first, second], nextPageToken: 'Page+/=2', pageInfo: { totalResults: 3 } },
    { items: [second, third, third], pageInfo: { totalResults: 3 } },
  ]
  api.pages.push(...pages)
  const result = await q.run(importAll)
  assert.equal(result.imported, 3)
  assert.equal(result.existing, 0)
  const query = { part: 'snippet,status', broadcastStatus: 'completed', broadcastType: 'all', maxResults: '50' }
  assert.deepEqual(calls, [
    { route: 'liveBroadcasts', id: null, method: 'GET', query },
    { route: 'liveBroadcasts', id: null, method: 'GET', query: { ...query, pageToken: 'Page+/=2' } },
  ])
  assert.equal(result.items.length, 3)
  for (const [event, time] of [
    [first, actualStartTime],
    [second, actualEndTime],
    [third, publishedAt],
  ]) {
    assert.deepEqual(
      result.items.find((i) => i.videoId === event.id),
      {
        videoId: event.id,
        title: event.snippet.title,
        status: 'processing',
        createdAt: Date.parse(time),
        nextCheckAt: Date.now(),
      },
    )
  }
  assert.deepEqual((await open().run(list)).items, result.items)
  assert.doesNotMatch(fs.readFileSync(index, 'utf8'), /DO_NOT_STORE|Page\+|Bearer/)
  advance(10 * minute)
  api.pages.push(...pages)
  const again = await open().run(importAll)
  assert.equal(again.imported, 0)
  assert.equal(again.existing, 3)
  assert.deepEqual(again.items, result.items)
  assert.equal(calls.length, 4)
  await open().tick()
  assert.deepEqual(
    calls.slice(4).map((c) => c.route),
    ['liveBroadcasts', 'captions', 'captions/track'],
  )
})

test('history fills placeholder titles and preserves pending retries and cached transcripts', async (t) => {
  const { q, api, calls, open, advance, doc } = fixture(t)
  const { item: ready } = await q.run(add)
  const saved = fs.readFileSync(doc)
  advance(minute)
  api.mode = 'processing'
  const pendingId = 'history0002'
  const { item: waiting } = await q.run({ ...add, videoId: pendingId })
  assert.equal(waiting.title, 'YouTube replay')
  advance(minute)
  calls.length = 0
  const pending = completed(pendingId, { actualStartTime, title: 'An earlier event' })
  api.pages.push({
    items: [completed(videoId, { title, actualStartTime }), pending, pending, completed('history0003')],
  })
  const result = await open().run(importAll)
  assert.equal(result.imported, 1)
  assert.equal(result.existing, 2)
  assert.equal(result.items.length, 3)
  const existing = result.items.find((i) => i.videoId === pendingId)
  assert.equal(existing.title, pending.snippet.title)
  assert.equal(existing.status, waiting.status)
  assert.equal(existing.nextCheckAt, waiting.nextCheckAt)
  const { item } = await open().run(get)
  assert.equal(item.status, 'ready')
  assert.deepEqual(item.cues, ready.cues)
  assert.deepEqual(item.ideas, ready.ideas)
  assert.deepEqual(fs.readFileSync(doc), saved)
  assert.deepEqual(
    calls.map((c) => c.route),
    ['liveBroadcasts'],
  )
})

test('foreign, incomplete and malformed history entries invalidate the entire import', async (t) => {
  const { q, api, open, advance, calls } = fixture(t)
  const foreign = completed('history0002', { channelId: channelId.toLowerCase(), title: 'DO_NOT_STORE' })
  const active = { ...completed('history0003'), status: { lifeCycleStatus: 'live' } }
  for (const bad of [
    foreign,
    active,
    completed('short'),
    completed('../bad-path'),
    completed('history0004', { publishedAt: 'bad-date' }),
  ]) {
    api.pages.push({ items: [completed(videoId), bad] })
    calls.length = 0
    const result = await q.run(importAll)
    assert.equal(calls.length, 1)
    assert(result.error)
    assert.doesNotMatch(result.error, /DO_NOT_STORE/)
    assert.deepEqual(await open().run(list), { items: [] })
    advance(10 * minute)
  }
})

test('a failed, malformed or looping second page leaves all existing replay data unchanged', async (t) => {
  const { q, index, api, open, calls, advance } = fixture(t)
  q.note(videoId, title)
  const before = await q.run(list)
  const original = fs.readFileSync(index)
  for (const second of [
    new Response('DO_NOT_STORE', { status: 503 }),
    { items: null },
    { items: [], pageInfo: { totalResults: 2 } },
    { items: [completed('history0003')], nextPageToken: 'loop' },
  ]) {
    api.pages.push({ items: [completed('history0002')], nextPageToken: 'loop' }, second)
    calls.length = 0
    const result = await open().run(importAll)
    assert(result.error)
    assert.doesNotMatch(result.error, /DO_NOT_STORE/)
    assert.equal(calls.length, 2)
    assert.deepEqual(await open().run(list), before)
    assert.deepEqual(fs.readFileSync(index), original)
    advance(10 * minute)
  }
})

test('history import applies private channel exclusions across repeated rows without retaining excluded details', async (t) => {
  const { q, dir, api, index, calls } = fixture(t)
  await q.run(list)
  const rules = join(dir, 'exclusions.json')
  fs.writeFileSync(rules, JSON.stringify({ v: 1, videoIds: [videoId], phrases: ['Rehearsal room'] }), { mode: 0o600 })
  api.pages.push(
    {
      items: [completed(videoId), completed('history0002'), completed('history0003', { title: 'REHEARSAL / ROOM' })],
      nextPageToken: 'last',
    },
    { items: [completed('history0002', { description: 'A rehearsal-room recording' }), completed('history0004')] },
  )
  const result = await q.run(importAll)
  assert.equal(result.imported, 1)
  assert.equal(result.excluded, 3)
  assert.deepEqual(
    result.items.map((item) => item.videoId),
    ['history0004'],
  )
  const original = fs.readFileSync(index, 'utf8')
  assert.doesNotMatch(original, /history0002|history0003|rehearsal|Xy_-1234567/i)
  fs.writeFileSync(rules, '{invalid')
  assert((await q.run(importAll)).error)
  assert.equal(calls.length, 2)
  assert.equal(fs.readFileSync(index, 'utf8'), original)
})

test('history import makes no requests while broadcasting or disconnected', async (t) => {
  const { q, calls, ctx } = fixture(t)
  ctx.busy = true
  assert((await q.run(importAll)).error)
  ctx.busy = false
  ctx.client = undefined
  assert((await q.run(importAll)).error)
  assert.deepEqual(calls, [])
})

test('a channel change during history pagination discards all pages for both accounts', async (t) => {
  const { q, ctx, api, calls, open } = fixture(t)
  api.pages.push({ items: [completed(videoId)], nextPageToken: 'last' }, { items: [completed('history0002')] })
  api.gate = async () => {
    if (calls.length === 2) ctx.channelId = 'another'
  }
  const result = await q.run(importAll)
  assert(result.error)
  assert.equal(calls.length, 2)
  assert.deepEqual(await open().run(list), { items: [] })
  ctx.channelId = channelId
  assert.deepEqual(await open().run(list), { items: [] })
})

test('checks back off over several days without hammering captions or losing delayed replays on restart', async (t) => {
  const { q, api, advance, checks, open } = fixture(t)
  api.mode = 'processing'
  const start = Date.now()
  q.note(videoId, title)
  await q.tick()
  for (let i = 0; i < 30; i++) await q.tick()
  assert.equal(checks(), 1)
  let item = (await q.run(get)).item
  for (let attempt = 1; item.nextCheckAt !== null; attempt++) {
    assert(attempt < 20)
    const wait = item.nextCheckAt - Date.now()
    assert(wait >= 10 * minute && wait <= day)
    advance(wait - 1)
    await open().tick()
    assert.equal(checks(), attempt)
    advance(1)
    await open().tick()
    assert.equal(checks(), attempt + 1)
    item = (await q.run(get)).item
  }
  assert(Date.now() - start >= 5 * day)
  assert.equal(item.status, 'unavailable')
  const stopped = checks()
  advance(day)
  await open().tick()
  assert.equal(checks(), stopped)
  api.mode = 'ready'
  assert.equal((await open().run(retry)).item.status, 'ready')
})

test('quota blocks other checks across restarts, while network errors are retryable and redacted', async (t) => {
  const { q, api, advance, checks, open } = fixture(t)
  api.mode = 'quota'
  q.note(videoId, title)
  await q.tick()
  const secondId = videoId.toLowerCase()
  q.note(secondId, 'Next')
  const { items } = await q.run(list)
  assert.deepEqual(
    items.map((i) => i.videoId),
    [secondId, videoId],
  )
  assert.equal(items[1].status, 'quota')
  assert(items.every((i) => i.nextCheckAt === Date.now() + day))
  advance(60 * minute)
  await open().tick()
  assert.match((await q.run({ action: 'retry', videoId: secondId })).error, /limit/)
  assert.equal(checks(), 1)
  advance(day)
  api.mode = 'throw'
  await open().tick()
  const { item } = await q.run({ action: 'get', videoId: secondId })
  assert.equal(item.status, 'retry')
  assert.doesNotMatch(JSON.stringify(item), /DO_NOT_STORE/)
  assert.equal(checks(), 2)
  assert.match((await q.run(retry)).error, /minute/)
  api.mode = 'ready'
  advance(minute)
  await open().tick()
  assert.equal((await q.run(get)).item.status, 'ready')
  assert.equal(checks(), 3)
})

test('concurrent queue users preserve both confirmations and share a single in-flight check', async (t) => {
  const { q, open, checks } = fixture(t)
  const other = open()
  q.note(videoId, title)
  other.note(videoId.toLowerCase(), 'Other replay')
  await Promise.all([q.tick(), other.tick(), open().tick()])
  const { items } = await open().run(list)
  assert.deepEqual(
    items.map((item) => item.videoId),
    [videoId.toLowerCase(), videoId],
  )
  assert.equal(items.filter((item) => item.status === 'ready').length, 1)
  assert.equal(checks(), 1)
})

test('a large backlog shares one daily automatic check budget', async (t) => {
  const { q, api, advance, checks, open } = fixture(t)
  api.mode = 'processing'
  for (let i = 0; i < 14; i++) q.note('video-' + i, title)
  await q.run(list)
  for (let i = 0; i < 20; i++) {
    await open().tick()
    advance(minute)
  }
  assert.equal(checks(), 12)
  const { items } = await q.run(list)
  assert(items.every((i) => i.nextCheckAt > Date.now()))
  advance(day)
  await open().tick()
  assert.equal(checks(), 13)
})

test('a channel change or starting an encoder during a check blocks the remaining caption requests', async (t) => {
  const { ctx, q, api, advance, calls, checks } = fixture(t)
  q.note(videoId, title)
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers()
  api.gate = async (route) => {
    if (route === 'liveBroadcasts') {
      entered.resolve()
      await release.promise
    }
  }
  const request = q.run(retry)
  await entered.promise
  assert.match((await q.run(retry)).error, /in progress/)
  await q.tick()
  assert.equal(checks(), 1)
  // A metadata write cannot be held up by a pending network response.
  q.note('next', 'Another show')
  assert.equal((await q.run(list)).items.length, 2)
  ctx.channelId = 'another'
  release.resolve()
  assert.match((await request).error, /changed/)
  assert.deepEqual(await q.run(list), { items: [] })
  ctx.channelId = channelId
  advance(6 * minute)
  api.gate = async () => {
    ctx.busy = true
  }
  await q.tick()
  assert.deepEqual(
    calls.map((c) => c.route),
    ['liveBroadcasts', 'liveBroadcasts'],
  )
  assert.equal((await q.run(get)).item.cues.length, 0)
})

test('damaged and mismatched private files never expose another transcript or get silently overwritten', async (t) => {
  const { q, index, doc, open } = fixture(t)
  q.note(videoId, title)
  await q.tick()
  const original = fs.readFileSync(index)
  const other = JSON.parse(fs.readFileSync(doc))
  fs.writeFileSync(doc, JSON.stringify({ ...other, channelId: 'DO_NOT_STORE' }))
  assert((await open().run(get)).error)
  for (const value of [
    'null',
    '{DO_NOT_STORE',
    JSON.stringify({ ...JSON.parse(original), channelId: 'DO_NOT_STORE' }),
  ]) {
    fs.writeFileSync(index, value)
    const fresh = open()
    assert.doesNotThrow(() => fresh.note('other', title))
    await fresh.tick()
    const result = await fresh.run(list)
    assert(result.error)
    assert.doesNotMatch(result.error, /DO_NOT_STORE|evani-replays-|SyntaxError/)
    assert.equal(fs.readFileSync(index, 'utf8'), value)
  }
})

test('a failed index commit recovers the complete transcript on restart without another download', async (t) => {
  const { q, doc, dir, index, open, advance, checks } = fixture(t)
  q.note(videoId, 'Before the title changed')
  const rename = fs.promises.rename
  let interrupted = false
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    if (to === index && fs.existsSync(doc) && !interrupted) {
      interrupted = true
      throw Error('DO_NOT_STORE')
    }
    return rename(from, to)
  })
  await q.tick()
  assert(interrupted)
  assert.equal(checks(), 1)
  assert.equal(JSON.parse(fs.readFileSync(index)).jobs[0].status, 'processing')
  assert.deepEqual(fs.readdirSync(dir).sort(), [key(videoId) + '.json', 'index.json'])
  advance(6 * minute)
  await open().tick()
  const { item } = await open().run(get)
  assert.equal(item.status, 'ready')
  assert.equal(item.title, title)
  assert.equal(item.ideas.length, 1)
  assert.equal(checks(), 1)
  assert.equal(JSON.parse(fs.readFileSync(index)).jobs[0].status, 'ready')
})

test('a removed transcript can be re-imported explicitly without re-downloading existing copies', async (t) => {
  const { q, doc, open, advance, checks } = fixture(t)
  const first = await q.run(add)
  assert.equal(first.item.status, 'ready')
  fs.unlinkSync(doc)
  advance(day)
  await open().tick()
  assert.match((await q.run(get)).error, /missing/)
  assert.equal(checks(), 1)
  assert.deepEqual(await open().run(add), first)
  assert.equal(checks(), 2)
})

test('a temporary disk failure cannot disrupt the encoder and the queued note is retried', async (t) => {
  const { root, q, ctx, checks } = fixture(t)
  ctx.busy = true
  fs.writeFileSync(root, 'unrelated')
  assert.doesNotThrow(() => q.note(videoId, title))
  assert((await q.run(list)).error)
  assert.equal(fs.readFileSync(root, 'utf8'), 'unrelated')
  fs.unlinkSync(root)
  assert.equal((await q.run(list)).items.length, 1)
  assert.equal(checks(), 0)
  ctx.busy = false
  await q.tick()
  assert.equal((await q.run(get)).item.status, 'ready')
})

test('auto-import resumes on restart, pauses on air and stops when turned off', async (t) => {
  const { q, api, open, ctx, advance, calls } = fixture(t)
  api.pages.push({ items: [] }, { items: [completed(videoId)] })
  assert.equal((await q.run(importAll)).autoImport, true)
  advance(29 * minute)
  await open().tick()
  assert.equal(calls.length, 1)
  advance(minute)
  ctx.busy = true
  await open().tick()
  assert.equal(calls.length, 1)
  ctx.busy = false
  await open().tick()
  assert.equal((await open().run(get)).item.status, 'ready')
  assert.equal(calls.length, 5)
  await open().run({ action: 'autoImport', enabled: false })
  advance(day)
  await open().tick()
  assert.equal(calls.length, 5)
  assert.equal(!!(await open().run(list)).autoImport, false)
  api.pages.push({ items: [completed(videoId)] })
  await q.run({ action: 'autoImport', enabled: true })
  await open().tick()
  assert.equal(calls.length, 6)
  assert.equal((await open().run(list)).items.length, 1)
})

test('private exclusions protect saved, manual and automatically confirmed replays without blocking eligible jobs', async (t) => {
  const { q, dir, calls, advance, open, doc } = fixture(t)
  await q.run(add)
  assert(fs.existsSync(doc))
  q.note('history0002', 'Training / run')
  await q.run(list)
  const rules = join(dir, 'exclusions.json')
  fs.writeFileSync(rules, JSON.stringify({ v: 1, videoIds: [videoId], phrases: ['training run', 'Do not store'] }), {
    mode: 0o600,
  })
  assert.deepEqual((await open().run(list)).items, [])
  assert((await q.run(get)).error)
  assert.match((await q.run(add)).error, /excluded/)
  assert.equal(calls.length, 3)
  assert(fs.existsSync(doc))
  q.note('history0003', 'Renamed', '＃ＴＲＡＩＮＩＮＧ-run')
  q.note('history0004', 'Good title')
  assert.deepEqual(
    (await q.run(list)).items.map((i) => i.videoId),
    ['history0004'],
  )
  advance(minute)
  await q.tick()
  assert.equal(calls.length, 4)
  assert.equal(calls[3].id, 'history0004')
  assert.deepEqual((await q.run(list)).items, [])
  advance(minute)
  assert.match((await q.run({ ...add, videoId: 'history0005' })).error, /excluded/)
  assert.equal(calls.length, 5)
  assert(calls.slice(3).every((c) => c.route === 'liveBroadcasts'))
})

test('channel backlog charges pending tracks less than downloads and retains its budget after restart', async (t) => {
  const { q, api, advance, open, calls } = fixture(t)
  api.pages.push({ items: Array.from({ length: 42 }, (_, i) => completed('history' + String(i).padStart(4, '0'))) })
  await q.run(importAll)
  api.mode = 'processing'
  for (let i = 0; i < 20; i++) {
    await open().tick()
    advance(5000)
  }
  assert.equal(calls.filter((c) => c.route === 'captions').length, 20)
  api.mode = 'ready'
  for (let i = 0; i < 20; i++) {
    await open().tick()
    advance(5000)
  }
  const { items } = await q.run(list)
  assert.equal(items.filter((i) => i.status === 'ready').length, 11)
  assert(items.filter((i) => i.status !== 'ready').every((i) => i.nextCheckAt > Date.now()))
  assert.equal(calls.filter((c) => c.route === 'captions').length, 31)
})
