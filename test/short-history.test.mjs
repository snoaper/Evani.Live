import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'short-history-'))
const outfile = join(dir, 'history.cjs')
await build({ entryPoints: ['preview/shortHistory.ts'], platform: 'node', bundle: true, outfile })
const { shortHistory } = createRequire(import.meta.url)(outfile)
rmSync(dir, { force: true, recursive: true })

const channelId = 'UC_fixture'
const mine = { items: [{ id: channelId, contentDetails: { relatedPlaylists: { uploads: 'UU_fixture' } } }] }
const hour = 3600000
const now = Date.parse('2030-07-14T18:00:00Z')
const when = (offset) => new Date(now + offset * hour).toISOString()
const playlist = (...ids) => ({ items: ids.map((videoId) => ({ contentDetails: { videoId } })) })
const scheduled = (id) => ({
  id,
  snippet: { channelId, title: id, publishedAt: when(-240) },
  status: { privacyStatus: 'private', publishAt: when(36) },
})
const published = (id, offset = -3) => ({
  id,
  snippet: { channelId, title: id, publishedAt: when(offset) },
  status: { privacyStatus: 'public' },
})

function fixture(t) {
  t.mock.method(Date, 'now', () => now)
  const blocked = t.mock.method(globalThis, 'fetch', async () => {
    throw Error('Unexpected non-fixture request')
  })
  t.after(() => assert.equal(blocked.mock.callCount(), 0))
  const calls = []
  const pages = []
  const client = {
    token: async () => 'fixture',
    fetch: async (input, init) => {
      const url = new URL(input)
      calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), origin: url.origin, ...init })
      const reply = pages.shift()
      return reply instanceof Response ? reply : Response.json(reply)
    },
  }
  return { client, calls, pages, read: (current = () => {}) => shortHistory(client, channelId, current) }
}

test('reads owned uploads, checking scheduled videos even after old uploads and sorting conflicts by release time', async (t) => {
  const { calls, pages, read } = fixture(t)
  const future = scheduled('later')
  future.status.publishAt = '2030-07-16T08:00:00+02:00'
  pages.push(
    mine,
    {
      ...playlist('recent', 'old', 'live', 'private', 'secret'),
      nextPageToken: 'next+/=',
      pageInfo: { totalResults: 7 },
    },
    {
      items: [
        published('old', -24.1),
        published('recent'),
        { ...published('live'), liveStreamingDetails: { actualEndTime: when(-1) } },
        { ...published('private'), status: { privacyStatus: 'private' } },
        { ...published('secret'), status: { privacyStatus: 'unlisted' } },
      ],
    },
    { ...playlist('later', 'edge'), pageInfo: { totalResults: 7 } },
    { items: [published('edge', -24), future] },
  )
  assert.deepEqual(await read(), [
    { id: 'edge', title: 'edge', start: when(-24), status: 'published' },
    { id: 'recent', title: 'recent', start: when(-3), status: 'published' },
    { id: 'later', title: 'later', start: when(36), status: 'scheduled' },
  ])
  assert.deepEqual(
    calls.map((c) => c.path.split('/').pop()),
    ['channels', 'playlistItems', 'videos', 'playlistItems', 'videos'],
  )
  assert.equal(calls[0].query.mine, 'true')
  assert.equal(calls[1].query.playlistId, 'UU_fixture')
  assert.equal(calls[3].query.pageToken, 'next+/=')
  assert.equal(calls[4].query.id, 'later,edge')
  assert(
    calls.every(
      (c) =>
        c.method === 'GET' &&
        c.origin === 'https://www.googleapis.com' &&
        c.headers.Authorization === 'Bearer fixture' &&
        c.redirect === 'error' &&
        !c.body,
    ),
  )
})

test('only an explicitly empty playlist is an empty history', async (t) => {
  const { pages, read } = fixture(t)
  pages.push(mine, { pageInfo: { totalResults: 0 } })
  assert.deepEqual(await read(), [])
  pages.push(mine, {})
  await assert.rejects(read())
})

test('missing, foreign, malformed, looping, or failed responses never yield a partial calendar', async (t) => {
  const { pages, read } = fixture(t)
  for (const replies of [
    [{ items: [{ ...mine.items[0], id: 'other' }] }],
    [mine, playlist('a'), { items: [] }],
    [mine, playlist('a'), { items: [published('other')] }],
    [
      mine,
      playlist('a'),
      { items: [{ ...published('a'), snippet: { ...published('a').snippet, channelId: 'other' } }] },
    ],
    [
      mine,
      playlist('a'),
      { items: [{ ...scheduled('a'), status: { privacyStatus: 'private', publishAt: '2030-02-31T12:00:00Z' } }] },
    ],
    [mine, { ...playlist('a'), pageInfo: { totalResults: 2 } }, { items: [published('a')] }],
    [
      mine,
      { ...playlist('a'), nextPageToken: 'x' },
      { items: [published('a')] },
      { ...playlist('b'), nextPageToken: 'x' },
      { items: [published('b')] },
    ],
    [
      mine,
      { ...playlist('a'), nextPageToken: 'x' },
      { items: [published('a')] },
      new Response('do not expose', { status: 503 }),
    ],
    [mine, playlist('a'), new Response('do not expose')],
  ]) {
    pages.push(...replies)
    await assert.rejects(read(), /Could not verify/)
    assert.equal(pages.length, 0)
  }
})

test('refuses API keys and rechecks channel ownership after token refresh and between pages', async (t) => {
  const { client, calls, pages, read } = fixture(t)
  client.apiKey = () => 'secret'
  await assert.rejects(read())
  delete client.apiKey
  let changed = false
  const guard = () => {
    if (changed) throw Error('channel changed')
  }
  client.token = async () => {
    changed = true
    return 'fixture'
  }
  await assert.rejects(read(guard), /channel changed/)
  assert.equal(calls.length, 0)
  changed = false
  client.token = async () => 'fixture'
  pages.push(mine, playlist('a'))
  await assert.rejects(
    read(() => {
      changed = calls.length === 2
      guard()
    }),
    /channel changed/,
  )
  assert.equal(calls.length, 2)
})
