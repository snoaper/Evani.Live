import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { build } from 'esbuild'

const dir = mkdtempSync(join(tmpdir(), 'evani-calendar-'))
const outfile = join(dir, 'calendar.cjs')
await build({ entryPoints: ['src/main/youtubeLiveCore.ts'], bundle: true, platform: 'node', outfile })
const {
  broadcastBody,
  getBroadcast,
  getStream,
  getStreamsById,
  listUpcomingCalendar,
  updateCalendarBroadcast,
  unbindCalendarBroadcast,
  setThumbnail,
} = createRequire(import.meta.url)(outfile)
rmSync(dir, { recursive: true, force: true })

const start = '2030-07-14T18:00:00.000Z'
const original = {
  id: 'test-1',
  etag: 'etag-A',
  snippet: {
    title: 'Rehearsal',
    description: 'Build a game',
    scheduledStartTime: start,
    scheduledEndTime: '2030-07-14T19:30:00Z',
    channelId: 'UC_test',
    thumbnails: { medium: { url: 'https://i.ytimg.com/vi/test-1/mqdefault.jpg' } },
  },
  status: { privacyStatus: 'private', lifeCycleStatus: 'ready', madeForKids: true, selfDeclaredMadeForKids: false },
  contentDetails: { enableAutoStart: true, enableDvr: true, latencyPreference: 'low', boundStreamId: 'feed' },
}
const draft = { title: 'Rehearsal', description: 'Build a game', startAt: new Date(start), privacy: 'private' }

// Every request, including the read after a write, stays inside this fixture.
function mock(...answers) {
  const calls = []
  const client = {
    token: async () => 'fixture',
    fetch: async (url, init) => {
      const { method, headers, body } = init
      const { pathname: path, searchParams } = new URL(url)
      calls.push({ method, headers, path, query: Object.fromEntries(searchParams), body: body && JSON.parse(body) })
      if (!answers.length) throw Error('Unexpected request')
      const result = answers.shift()
      return result instanceof Response ? result : Response.json(result)
    },
  }
  return { calls, client }
}
const current = (item = original) => getBroadcast(mock({ items: [item] }).client, item.id)

test('receiver checks correlate only valid requested IDs and fail closed on ambiguous results', async () => {
  const raw = (id) => ({
    id,
    cdn: { ingestionInfo: { rtmpsIngestionAddress: 'rtmps://a.youtube.com/live2', streamName: 'PRIVATE' } },
    status: { streamStatus: 'active', healthStatus: { status: 'good' } },
  })
  const { client, calls } = mock(
    { items: [raw('elsewhere'), raw('tall'), raw('wide')] },
    { items: [raw('elsewhere')] },
    { items: [raw('wide'), raw('wide')] },
  )
  const result = await getStreamsById(client, ['wide', 'tall', 'wide'])
  assert.equal(result.size, 2)
  assert.equal(result.get('tall').id, 'tall')
  assert.equal(result.get('wide').id, 'wide')
  assert.deepEqual(calls[0].query, { part: 'cdn,status', id: 'wide,tall' })
  assert.equal(await getStream(client, 'wide'), null)
  await assert.rejects(getStreamsById(client, ['wide', 'tall']), { reason: 'badStream' })
  for (const invalid of [[], ['wide,tall'], Array.from({ length: 51 }, (_, n) => String(n))])
    await assert.rejects(getStreamsById(client, invalid), { reason: 'badId' })
  assert.equal(calls.length, 3)
})

test('the broadcast API preserves Auto-stop by default and supports opt-out for encoder recovery', async () => {
  const plan = { ...draft, latency: 'low' }
  assert.equal(broadcastBody(plan).contentDetails.enableAutoStop, true)
  assert.equal(broadcastBody({ ...plan, enableAutoStop: false }).contentDetails.enableAutoStop, false)
  assert.equal((await current()).autoStop, null)
  for (const enabled of [true, false]) {
    const event = await current({
      ...original,
      contentDetails: { ...original.contentDetails, enableAutoStop: enabled },
    })
    assert.equal(event.autoStop, enabled)
  }
})

test('a failed start detaches the stream without deleting an event or passing an empty stream id', async () => {
  const { client, calls } = mock({ id: original.id, contentDetails: {} }, original)
  await assert.rejects(unbindCalendarBroadcast(client, 'invalid/id'), { reason: 'badId' })
  await unbindCalendarBroadcast(client, original.id)
  await assert.rejects(unbindCalendarBroadcast(client, original.id), { reason: 'unconfirmedUnbind' })
  assert.equal(calls.length, 2)
  for (const call of calls) {
    assert.equal(call.method, 'POST')
    assert.equal(call.path, '/youtube/v3/liveBroadcasts/bind')
    assert.deepEqual(call.query, { id: original.id, part: 'id,contentDetails' })
    assert.equal(call.body, undefined)
  }
})

test('calendar reads every upcoming page with one filter, sorts by time and includes Studio events', async () => {
  const second = {
    ...original,
    id: 'test-2',
    snippet: { ...original.snippet, scheduledStartTime: '2030-07-12T12:00:00Z', isDefaultBroadcast: false },
    status: { ...original.status, selfDeclaredMadeForKids: undefined },
    contentDetails: { enableAutoStart: false },
  }
  const { calls, client } = mock(
    { items: [original], pageInfo: { totalResults: 2 }, nextPageToken: 'next+/=' },
    { items: [second], pageInfo: { totalResults: 2 } },
  )
  const earlier = await listUpcomingCalendar(client)
  assert.deepEqual(
    earlier.map((b) => b.id),
    ['test-2', 'test-1'],
  )
  assert.equal(earlier[0].madeForKids, true)
  assert.equal(earlier[0].autoStart, false)
  assert.equal(earlier[1].madeForKids, false)
  assert.equal(earlier[1].autoStart, true)
  assert.equal(earlier[1].channelId, 'UC_test')
  assert.equal(earlier[1].thumbnailUrl, original.snippet.thumbnails.medium.url)
  assert.equal(earlier[1].etag, original.etag)
  assert.equal(earlier[1].scheduledEnd, original.snippet.scheduledEndTime)
  const params = {
    part: 'snippet,status,contentDetails',
    broadcastStatus: 'upcoming',
    broadcastType: 'all',
    maxResults: '50',
  }
  assert.deepEqual(
    calls.map((r) => r.query),
    [params, { ...params, pageToken: 'next+/=' }],
  )
  assert.ok(calls.every((r) => r.method === 'GET'))
  assert.deepEqual(await listUpcomingCalendar(mock({ items: [], pageInfo: { totalResults: 0 } }).client), [])
  assert.deepEqual(await listUpcomingCalendar(mock({ pageInfo: { totalResults: 0 } }).client), [])
})

test('malformed, incomplete or looping pages never replace a complete calendar', async () => {
  for (const pages of [
    [{}],
    [{ items: [null] }],
    [{ items: [{ ...original, id: 'x'.repeat(129) }] }],
    [{ items: [original], pageInfo: { totalResults: 2 } }],
    [{ items: [original], nextPageToken: 'n' }, { items: [original] }],
    [
      { items: [], nextPageToken: 'n' },
      { items: [], nextPageToken: 'n' },
    ],
    Array.from({ length: 21 }, (_, i) => ({ items: [], nextPageToken: 'n' + i })),
  ]) {
    const { client, calls } = mock(...pages)
    await assert.rejects(listUpcomingCalendar(client), { reason: 'incompleteCalendar' })
    assert.ok(calls.length <= 20)
  }
})

test('adding a calendar thumbnail still passes media bytes without conditional update headers', async () => {
  const image = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9)
  let request
  await setThumbnail(
    {
      token: async () => 'fixture',
      fetch: async (_url, init) => {
        request = init
        return Response.json({})
      },
    },
    original.id,
    image,
  )
  assert.equal(request.headers['Content-Type'], 'image/jpeg')
  assert.equal(request.headers['If-Match'], undefined)
  assert.equal(request.body, image)
})

test('unverified thumbnail origins and malformed audience or version fields are discarded', async () => {
  for (const url of [
    'http://i.ytimg.com/x',
    'https://i.ytimg.com.example.org/x',
    'https://i.ytimg.com@x.test/img',
    'data:image/png;base64,abc',
  ]) {
    const event = await current({
      ...original,
      etag: 'tag\r\nInjected: value',
      status: { madeForKids: 'yes' },
      snippet: { ...original.snippet, thumbnails: { high: { url } } },
      contentDetails: {},
    })
    assert.equal(event.thumbnailUrl, null)
    assert.equal(event.autoStart, null)
    assert.equal(event.madeForKids, null)
    assert.equal(event.etag, undefined)
  }
})

test('changing visibility never writes audience or content settings, then reads back all parts', async () => {
  const updated = { ...original, etag: 'etag-B', status: { ...original.status, privacyStatus: 'unlisted' } }
  const { client, calls } = mock({ id: original.id, status: updated.status }, { items: [updated] })
  const after = await updateCalendarBroadcast(client, await current(), { ...draft, privacy: 'unlisted' })
  assert.equal(after.etag, 'etag-B')
  assert.equal(after.privacy, 'unlisted')
  assert.equal(after.dvr, true)
  assert.equal(after.madeForKids, false)
  assert.deepEqual(
    calls.map((r) => r.method),
    ['PUT', 'GET'],
  )
  assert.equal(calls[0].headers['If-Match'], '"etag-A"')
  assert.equal(calls[0].query.part, 'status')
  assert.deepEqual(calls[0].body, { id: original.id, status: { privacyStatus: 'unlisted' } })
  assert.deepEqual(calls[1].query, { part: 'snippet,status,contentDetails', id: original.id })
})

test('moving an event preserves duration, including a midnight crossing, and only edits requested fields', async () => {
  const startAt = new Date('2030-09-11T23:45:00Z')
  const snippet = {
    scheduledStartTime: startAt.toISOString(),
    scheduledEndTime: '2030-09-12T01:15:00.000Z',
    description: '',
  }
  const status = { privacyStatus: 'public' }
  const result = {
    ...original,
    snippet: { ...original.snippet, ...snippet },
    status: { ...original.status, ...status },
    etag: 'etag-B',
  }
  const { client, calls } = mock(result)
  const before = await current({ ...original, etag: '"tag-1"' })
  const after = await updateCalendarBroadcast(client, before, { ...draft, startAt, description: '', privacy: 'public' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].headers['If-Match'], '"tag-1"')
  assert.equal(calls[0].query.part, 'snippet,status')
  assert.deepEqual(calls[0].body, { id: original.id, snippet, status })
  assert.equal(after.scheduledEnd, snippet.scheduledEndTime)
  assert.equal(after.autoStart, true)
})

test('a title change supplies the required start, unchanged edits do nothing and stale edits never retry', async () => {
  const { client, calls } = mock(Response.json({ error: {} }, { status: 412 }))
  const before = await current()
  assert.equal(await updateCalendarBroadcast(client, before, draft), before)
  await assert.rejects(updateCalendarBroadcast(client, before, { ...draft, title: 'New' }), {
    status: 412,
    reason: 'calendarChanged',
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].query.part, 'snippet')
  assert.deepEqual(calls[0].body, { id: original.id, snippet: { title: 'New', scheduledStartTime: start } })
})

test('live, unscheduled or invalid events stay untouched and a mismatched readback is never a successful edit', async () => {
  const before = await current()
  const { client, calls } = mock({ id: original.id }, { items: [{ ...original, id: 'another' }] })
  const change = { ...draft, startAt: new Date('2030-10-10T12:00:00Z') }
  for (const override of [
    { life: 'live' },
    { scheduledStart: new Date(0).toISOString() },
    { scheduledEnd: 'bad' },
    { etag: '*' },
  ])
    await assert.rejects(updateCalendarBroadcast(client, { ...before, ...override }, change))
  assert.equal(calls.length, 0)
  await assert.rejects(updateCalendarBroadcast(client, before, change), { reason: 'unconfirmedCalendar' })
  await assert.rejects(
    updateCalendarBroadcast(mock(original).client, before, { ...draft, title: 'Unconfirmed edit' }),
    { reason: 'unconfirmedCalendar' },
  )
  await assert.rejects(updateCalendarBroadcast(mock(original).client, { ...before, channelId: 'UC_another' }, change), {
    reason: 'unconfirmedCalendar',
  })
  assert.deepEqual(
    calls.map((r) => r.method),
    ['PUT', 'GET'],
  )
})
